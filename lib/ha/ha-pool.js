/**
 * Rockwell Tax & Digital Strategies Inc.
 * High Availability (HA) Database Pool & Dynamic Query Router
 *
 * Implements transparent routing, automatic failover, outbox streaming,
 * and zero-breaking-change drop-in compatibility with pg.Pool.
 */

const { Pool } = require('pg');
const { haConfig } = require('./config');
const { HaHealthMonitor } = require('./health-monitor');
const { HaFailoverManager } = require('./failover-manager');
const { syncOutboxBatch, getOutboxStats } = require('./outbox-sync');

class HaDatabasePool {
  constructor(customConfig = {}) {
    this.config = { ...haConfig, ...customConfig };
    this.isProduction = this.config.isProduction;

    // Initialize underlying pg.Pool instances
    this.neonPool = this.config.neonUrl
      ? new Pool({
          connectionString: this.config.neonUrl,
          ssl: { rejectUnauthorized: false },
          max: this.config.poolMax,
          idleTimeoutMillis: this.config.poolIdleTimeoutMs,
          connectionTimeoutMillis: this.config.poolConnectionTimeoutMs,
          statement_timeout: this.config.statementTimeoutMs
        })
      : null;

    if (this.neonPool) {
      this.neonPool.on('error', (err) => {
        console.error('[HA-Pool] Unexpected error on idle Neon DB client:', err.message);
      });
    }

    this.supabasePool = this.config.supabaseUrl
      ? new Pool({
          connectionString: this.config.supabaseUrl,
          ssl: { rejectUnauthorized: false },
          max: this.config.poolMax,
          idleTimeoutMillis: this.config.poolIdleTimeoutMs,
          connectionTimeoutMillis: this.config.poolConnectionTimeoutMs,
          statement_timeout: this.config.statementTimeoutMs
        })
      : null;

    if (this.supabasePool) {
      this.supabasePool.on('error', (err) => {
        console.error('[HA-Pool] Unexpected error on idle Supabase DB client:', err.message);
      });
    }

    // Health Monitor & Failover Manager
    this.healthMonitor = new HaHealthMonitor({
      neonPool: this.neonPool,
      supabasePool: this.supabasePool,
      checkIntervalMs: this.config.healthCheckIntervalMs,
      checkTimeoutMs: this.config.healthCheckTimeoutMs,
      failoverThreshold: this.config.consecutiveFailuresThreshold,
      recoveryThreshold: this.config.consecutiveRecoveryThreshold,
      holdDownMs: this.config.failbackHoldDownMs,
      initialActive: 'neon'
    });

    this.failoverManager = new HaFailoverManager(this.healthMonitor, {
      neonPool: this.neonPool,
      supabasePool: this.supabasePool
    });

    // Background sync worker timer
    this.syncTimer = null;
    this.isSyncing = false;
  }

  start() {
    this.healthMonitor.start();

    // Start background outbox replication worker if Supabase is configured
    if (this.supabasePool && !this.syncTimer) {
      this.syncTimer = setInterval(() => {
        this.runBackgroundSync().catch(() => {});
      }, this.config.syncIntervalMs);
    }
  }

  stop() {
    this.healthMonitor.stop();
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
  }

  async runBackgroundSync() {
    if (this.isSyncing) return;
    this.isSyncing = true;

    try {
      const active = this.healthMonitor.activeDatabase;
      if (active === 'neon' && this.healthMonitor.nodes.neon.healthy && this.healthMonitor.nodes.supabase.healthy) {
        // Normal mode: Stream changes from Neon to Supabase
        await syncOutboxBatch({
          sourcePool: this.neonPool,
          targetPool: this.supabasePool,
          sourceNode: 'neon',
          targetNode: 'supabase',
          batchSize: this.config.syncBatchSize,
          maxRetries: this.config.syncMaxRetries
        });
      }
    } catch (err) {
      // Sync errors handled inside outbox-sync with retry backoff
    } finally {
      this.isSyncing = false;
    }
  }

  getActivePool() {
    const active = this.healthMonitor.activeDatabase;
    if (active === 'supabase' && this.supabasePool) {
      return this.supabasePool;
    }
    return this.neonPool || this.supabasePool;
  }

  async query(text, params) {
    const pool = this.getActivePool();
    if (!pool) {
      throw new Error('No database pool is available in HA cluster.');
    }

    try {
      return await pool.query(text, params);
    } catch (err) {
      // Check if error is a fatal connection or network outage
      const isConnError = /timeout|connection terminated|connect ECONNREFUSED|getaddrinfo|57P01/i.test(err.message);

      if (isConnError && this.healthMonitor.activeDatabase === 'neon' && this.supabasePool) {
        console.warn(`[HA-Pool] Neon connection error during query (${err.message}). Triggering failover check.`);
        // Force immediate health probe to evaluate failover
        await this.healthMonitor.probeAll();

        // If failover promoted Supabase, retry query safely
        if (this.healthMonitor.activeDatabase === 'supabase') {
          return await this.supabasePool.query(text, params);
        }
      }

      throw err;
    }
  }

  async getClient() {
    const pool = this.getActivePool();
    if (!pool) {
      throw new Error('No database pool is available in HA cluster.');
    }
    return await pool.connect();
  }

  // Backward-compatible pool getter/interface
  get pool() {
    return {
      query: (text, params) => this.query(text, params),
      connect: () => this.getClient(),
      end: () => this.end(),
      on: (event, handler) => {
        if (this.neonPool) this.neonPool.on(event, handler);
        if (this.supabasePool) this.supabasePool.on(event, handler);
      }
    };
  }

  async end() {
    this.stop();
    const closes = [];
    if (this.neonPool && !this.neonPool.ending && !this.neonPool.ended) {
      closes.push(this.neonPool.end().catch(() => {}));
    }
    if (this.supabasePool && !this.supabasePool.ending && !this.supabasePool.ended) {
      closes.push(this.supabasePool.end().catch(() => {}));
    }
    await Promise.all(closes);
  }

  async getHaStatus({ autoSync = false } = {}) {
    // Ensure initial health probe has completed on cold serverless invocations
    if (
      (this.neonPool && this.healthMonitor.nodes.neon.healthy === null) ||
      (this.supabasePool && this.healthMonitor.nodes.supabase.healthy === null)
    ) {
      await this.healthMonitor.probeAll().catch(() => {});
    }

    if (
      autoSync &&
      this.supabasePool &&
      this.healthMonitor.nodes.neon.healthy &&
      this.healthMonitor.nodes.supabase.healthy
    ) {
      const active = this.healthMonitor.activeDatabase;
      const sourcePool = active === 'supabase' ? this.supabasePool : this.neonPool;
      const preStats = await getOutboxStats(sourcePool);
      if (preStats.pending > 0) {
        await this.syncPending().catch(() => {});
      }
    }

    const monitorStatus = this.healthMonitor.getStatus();
    const [neonOutbox, supOutbox] = await Promise.all([
      getOutboxStats(this.neonPool),
      getOutboxStats(this.supabasePool)
    ]);

    return {
      ...monitorStatus,
      outbox: {
        neon: neonOutbox,
        supabase: supOutbox
      },
      hasSupabaseConfigured: Boolean(this.supabasePool),
      timestamp: new Date().toISOString()
    };
  }

  async triggerHealthCheck() {
    await this.healthMonitor.probeAll();
    return await this.getHaStatus();
  }

  async syncPending() {
    if (!this.neonPool || !this.supabasePool) {
      return { syncedCount: 0, errorCount: 0, remaining: 0 };
    }
    if (this.isSyncing) {
      return { syncedCount: 0, errorCount: 0, remaining: 0, skipped: true };
    }

    this.isSyncing = true;
    let totalSynced = 0;
    let totalErrors = 0;
    let remaining = 0;

    try {
      const active = this.healthMonitor.activeDatabase;
      const sourcePool = active === 'supabase' ? this.supabasePool : this.neonPool;
      const targetPool = active === 'supabase' ? this.neonPool : this.supabasePool;
      const sourceNode = active === 'supabase' ? 'supabase' : 'neon';
      const targetNode = active === 'supabase' ? 'neon' : 'supabase';

      for (let batch = 0; batch < 10; batch++) {
        const res = await syncOutboxBatch({
          sourcePool,
          targetPool,
          sourceNode,
          targetNode,
          batchSize: 100,
          maxRetries: 10
        });
        totalSynced += res.syncedCount;
        totalErrors += res.errorCount;
        remaining = res.remaining;
        if (remaining === 0 || res.syncedCount === 0) break;
      }

      return { syncedCount: totalSynced, errorCount: totalErrors, remaining };
    } finally {
      this.isSyncing = false;
    }
  }

  async triggerFailover(target = 'supabase', reason = 'Manual admin failover trigger') {
    return await this.failoverManager.executeFailover(reason);
  }

  async triggerFailback() {
    return await this.failoverManager.executeFailback();
  }
}

module.exports = {
  HaDatabasePool
};
