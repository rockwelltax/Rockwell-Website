/**
 * Rockwell Tax & Digital Strategies Inc.
 * High Availability (HA) Health Monitor
 *
 * Continuously evaluates database health, detects outages, manages circuit breakers,
 * avoids flapping, and coordinates failover/failback triggers.
 */

const { EventEmitter } = require('events');

class HaHealthMonitor extends EventEmitter {
  constructor(options = {}) {
    super();
    this.neonPool = options.neonPool || null;
    this.supabasePool = options.supabasePool || null;

    this.checkIntervalMs = options.checkIntervalMs || 5000;
    this.checkTimeoutMs = options.checkTimeoutMs || 2500;
    this.failoverThreshold = options.failoverThreshold || 2;
    this.recoveryThreshold = options.recoveryThreshold || 2;
    this.holdDownMs = options.holdDownMs || 5000;

    this.activeDatabase = options.initialActive || 'neon';
    this.state = 'NORMAL'; // 'NORMAL', 'FAILOVER', 'RECOVERING', 'DEGRADED'
    this.fenceToken = 1;

    this.nodes = {
      neon: {
        healthy: null,
        latencyMs: null,
        lastProbe: null,
        lastSuccess: null,
        consecutiveFailures: 0,
        consecutiveSuccesses: 0,
        lastError: null
      },
      supabase: {
        healthy: null,
        latencyMs: null,
        lastProbe: null,
        lastSuccess: null,
        consecutiveFailures: 0,
        consecutiveSuccesses: 0,
        lastError: null
      }
    };

    this.events = [];
    this.timer = null;
    this.isProbing = false;
    this.lastRecoveryDetectedAt = null;
    this.isPaused = false;
  }

  setPools(neonPool, supabasePool) {
    this.neonPool = neonPool;
    this.supabasePool = supabasePool;
  }

  logEvent(type, message, metadata = {}) {
    const entry = {
      timestamp: new Date().toISOString(),
      type,
      message,
      activeDatabase: this.activeDatabase,
      state: this.state,
      fenceToken: this.fenceToken,
      ...metadata
    };
    this.events.unshift(entry);
    if (this.events.length > 100) this.events.pop();
    this.emit('ha-event', entry);
    console.log(`[HA-Monitor] [${type}] ${message}`);
  }

  start() {
    if (this.timer) return;
    // Initial probe
    this.probeAll().catch(() => {});
    this.timer = setInterval(() => {
      if (!this.isPaused) {
        this.probeAll().catch((err) => {
          console.error('[HA-Monitor] Unhandled probe error:', err.message);
        });
      }
    }, this.checkIntervalMs);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  pause() {
    this.isPaused = true;
  }

  resume() {
    this.isPaused = false;
  }

  async probeNode(name, pool) {
    const node = this.nodes[name];
    node.lastProbe = new Date().toISOString();

    if (!pool) {
      node.healthy = false;
      node.lastError = 'Pool not configured';
      return false;
    }

    const start = Date.now();
    let timeoutHandle;

    try {
      const probePromise = pool.query('SELECT 1 AS probe_alive');
      const timeoutPromise = new Promise((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error(`Probe timeout after ${this.checkTimeoutMs}ms`));
        }, this.checkTimeoutMs);
      });

      await Promise.race([probePromise, timeoutPromise]);
      clearTimeout(timeoutHandle);

      node.latencyMs = Date.now() - start;
      node.healthy = true;
      node.lastSuccess = new Date().toISOString();
      node.consecutiveFailures = 0;
      node.consecutiveSuccesses += 1;
      node.lastError = null;
      return true;
    } catch (err) {
      clearTimeout(timeoutHandle);
      node.latencyMs = Date.now() - start;
      node.healthy = false;
      node.consecutiveSuccesses = 0;
      node.consecutiveFailures += 1;
      node.lastError = err.message;
      return false;
    }
  }

  async probeAll() {
    if (this.isProbing) return;
    this.isProbing = true;

    try {
      const [neonOk, supabaseOk] = await Promise.all([
        this.probeNode('neon', this.neonPool),
        this.probeNode('supabase', this.supabasePool)
      ]);

      await this.evaluateClusterState(neonOk, supabaseOk);
    } finally {
      this.isProbing = false;
    }
  }

  async evaluateClusterState(neonOk, supabaseOk) {
    const neonNode = this.nodes.neon;
    const supabaseNode = this.nodes.supabase;

    // SCENARIO 1: Primary Neon went down while active
    if (this.activeDatabase === 'neon') {
      if (!neonOk && neonNode.consecutiveFailures >= this.failoverThreshold) {
        if (supabaseOk) {
          this.logEvent(
            'FAILOVER_TRIGGERED',
            `Neon outage confirmed (${neonNode.consecutiveFailures} consecutive probe failures). Failover to Supabase initiated.`,
            { error: neonNode.lastError }
          );
          this.emit('trigger-failover', {
            target: 'supabase',
            reason: `Neon failure: ${neonNode.lastError}`
          });
        } else {
          if (this.state !== 'DEGRADED') {
            this.state = 'DEGRADED';
            this.logEvent(
              'CLUSTER_DEGRADED',
              'CRITICAL: Both Neon and Supabase are unavailable! Operating in degraded error state.'
            );
          }
        }
      }
    }

    // SCENARIO 2: Operating on Supabase (Secondary Active) & Neon is showing recovery signs
    if (this.activeDatabase === 'supabase') {
      if (neonOk && neonNode.consecutiveSuccesses >= this.recoveryThreshold) {
        const now = Date.now();
        if (!this.lastRecoveryDetectedAt) {
          this.lastRecoveryDetectedAt = now;
          this.logEvent(
            'RECOVERY_DETECTED',
            `Neon responded healthy for ${neonNode.consecutiveSuccesses} probes. Stabilizing before failback...`
          );
        } else if (now - this.lastRecoveryDetectedAt >= this.holdDownMs) {
          if (this.state !== 'RECOVERING' && this.state !== 'FAILBACK') {
            this.state = 'RECOVERING';
            this.logEvent(
              'FAILBACK_INITIATED',
              'Neon has stabilized. Triggering reverse synchronization and data integrity verification before switching.'
            );
            this.emit('trigger-failback');
          }
        }
      } else if (!neonOk) {
        // Reset recovery timer if Neon hiccups during stabilization
        this.lastRecoveryDetectedAt = null;
      }
    }
  }

  getStatus() {
    return {
      activeDatabase: this.activeDatabase,
      state: this.state,
      fenceToken: this.fenceToken,
      lastRecoveryDetectedAt: this.lastRecoveryDetectedAt
        ? new Date(this.lastRecoveryDetectedAt).toISOString()
        : null,
      nodes: {
        neon: { ...this.nodes.neon },
        supabase: { ...this.nodes.supabase }
      },
      events: this.events.slice(0, 20)
    };
  }
}

module.exports = {
  HaHealthMonitor
};
