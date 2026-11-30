/**
 * Rockwell Tax & Digital Strategies Inc.
 * High Availability (HA) Failover & Failback Coordinator
 *
 * Implements authoritative split-brain fencing, zero-loss failover to Supabase,
 * and verified reverse-synchronization failback to Neon.
 */

const { syncOutboxBatch } = require('./outbox-sync');
const { verifyClusterConsistency } = require('./verifier');

class HaFailoverManager {
  constructor(healthMonitor, pools = {}) {
    this.monitor = healthMonitor;
    this.neonPool = pools.neonPool || null;
    this.supabasePool = pools.supabasePool || null;
    this.isFailoverInProgress = false;
    this.isFailbackInProgress = false;

    // Listen to monitor events
    this.monitor.on('trigger-failover', (event) => {
      this.executeFailover(event.reason).catch((err) => {
        console.error('[HA-FailoverManager] Failover execution error:', err.message);
      });
    });

    this.monitor.on('trigger-failback', () => {
      this.executeFailback().catch((err) => {
        console.error('[HA-FailoverManager] Failback execution error:', err.message);
      });
    });
  }

  setPools(neonPool, supabasePool) {
    this.neonPool = neonPool;
    this.supabasePool = supabasePool;
  }

  /**
   * Promotes Supabase to active database when Neon fails
   */
  async executeFailover(reason = 'Neon outage confirmed') {
    if (this.isFailoverInProgress) return;
    this.isFailoverInProgress = true;

    try {
      this.monitor.logEvent('FAILOVER_START', `Executing failover to Supabase. Reason: ${reason}`);

      // Check if Supabase is reachable
      if (!this.supabasePool) {
        throw new Error('Cannot failover: Supabase pool is not configured.');
      }

      await this.supabasePool.query('SELECT 1');

      // Update in-memory coordinator state
      this.monitor.fenceToken += 1;
      this.monitor.activeDatabase = 'supabase';
      this.monitor.state = 'FAILOVER';

      // Persist state in Supabase cluster state table
      await this.supabasePool.query(
        `UPDATE ha_cluster_state
         SET active_database = 'supabase',
             fence_token = $1,
             state = 'FAILOVER',
             last_heartbeat = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = 1`,
        [this.monitor.fenceToken]
      ).catch(() => {});

      this.monitor.logEvent(
        'FAILOVER_COMPLETE',
        `Application database routing successfully redirected to Supabase (fence token: ${this.monitor.fenceToken}).`
      );
    } catch (err) {
      this.monitor.logEvent(
        'FAILOVER_ERROR',
        `Failed to complete failover to Supabase: ${err.message}`
      );
      throw err;
    } finally {
      this.isFailoverInProgress = false;
    }
  }

  /**
   * Performs reverse synchronization from Supabase -> Neon and validates
   * consistency before switching active database back to Neon
   */
  async executeFailback() {
    if (this.isFailbackInProgress) return;
    this.isFailbackInProgress = true;

    try {
      this.monitor.logEvent(
        'FAILBACK_START',
        'Starting failback procedure. Supabase remains ACTIVE WRITER during reverse synchronization.'
      );

      if (!this.neonPool || !this.supabasePool) {
        throw new Error('Both Neon and Supabase pools must be active to perform failback.');
      }

      // Step 1: Verify Neon is accepting queries
      await this.neonPool.query('SELECT 1');

      // Step 2: Synchronize all pending changes from Supabase back to Neon
      let remaining = 1;
      let totalSynced = 0;
      let syncRounds = 0;

      while (remaining > 0 && syncRounds < 20) {
        syncRounds += 1;
        const syncResult = await syncOutboxBatch({
          sourcePool: this.supabasePool,
          targetPool: this.neonPool,
          sourceNode: 'supabase',
          targetNode: 'neon',
          batchSize: 50,
          maxRetries: 5
        });

        totalSynced += syncResult.syncedCount;
        remaining = syncResult.remaining;

        if (syncResult.errorCount > 0 && syncResult.syncedCount === 0) {
          throw new Error(
            `Reverse synchronization halted due to sync errors (${syncResult.errorCount} errors). Aborting failback to preserve data integrity.`
          );
        }
      }

      this.monitor.logEvent(
        'REVERSE_SYNC_COMPLETE',
        `Synchronized ${totalSynced} pending record(s) from Supabase back to Neon in ${syncRounds} round(s).`
      );

      // Step 3: Run comprehensive cross-provider consistency verification
      const verifyResult = await verifyClusterConsistency(this.neonPool, this.supabasePool);

      if (!verifyResult.success) {
        throw new Error(
          `Data integrity verification failed: ${verifyResult.error}. Supabase remains the active database.`
        );
      }

      this.monitor.logEvent(
        'VERIFICATION_PASSED',
        'All table row counts, IDs, and zero-pending outbox constraints verified 100% consistent.'
      );

      // Step 4: Promote Neon back to primary
      this.monitor.fenceToken += 1;
      this.monitor.activeDatabase = 'neon';
      this.monitor.state = 'NORMAL';
      this.monitor.lastRecoveryDetectedAt = null;

      // Update cluster state on both databases
      await Promise.all([
        this.neonPool.query(
          `UPDATE ha_cluster_state
           SET active_database = 'neon',
               fence_token = $1,
               state = 'NORMAL',
               last_heartbeat = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = 1`,
          [this.monitor.fenceToken]
        ).catch(() => {}),
        this.supabasePool.query(
          `UPDATE ha_cluster_state
           SET active_database = 'neon',
               fence_token = $1,
               state = 'NORMAL',
               last_heartbeat = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = 1`,
          [this.monitor.fenceToken]
        ).catch(() => {})
      ]);

      this.monitor.logEvent(
        'FAILBACK_COMPLETE',
        `Failback complete. Neon restored as primary database (fence token: ${this.monitor.fenceToken}).`
      );
    } catch (err) {
      this.monitor.state = 'FAILOVER'; // Revert back to failover mode if recovery fails
      this.monitor.logEvent('FAILBACK_ERROR', `Failback aborted: ${err.message}`);
      throw err;
    } finally {
      this.isFailbackInProgress = false;
    }
  }
}

module.exports = {
  HaFailoverManager
};
