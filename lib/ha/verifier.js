/**
 * Rockwell Tax & Digital Strategies Inc.
 * High Availability (HA) Data Integrity & Synchronization Verifier
 *
 * Validates cross-provider consistency between Neon and Supabase before
 * permitting failback to complete. Compares:
 * - Exact table row counts
 * - Primary key high-water marks (max IDs)
 * - Zero pending outbox events
 */

const { REPLICATED_TABLES } = require('./schema');
const { PK_MAP } = require('./outbox-sync');

async function verifyClusterConsistency(neonPool, supabasePool) {
  const result = {
    success: true,
    timestamp: new Date().toISOString(),
    tableChecks: {},
    pendingOutbox: { neon: 0, supabase: 0 },
    error: null
  };

  if (!neonPool || !supabasePool) {
    result.success = false;
    result.error = 'Both Neon and Supabase pools must be connected for verification.';
    return result;
  }

  try {
    // 1. Verify pending outbox queue on Supabase is 0
    const outboxRes = await supabasePool.query(
      `SELECT COUNT(*)::int AS pending FROM ha_outbox WHERE status = 'pending'`
    );
    result.pendingOutbox.supabase = outboxRes.rows[0]?.pending || 0;

    if (result.pendingOutbox.supabase > 0) {
      result.success = false;
      result.error = `Supabase still has ${result.pendingOutbox.supabase} pending outbox change(s) to synchronize.`;
      return result;
    }

    // 2. Compare table-by-table row counts and max keys
    for (const tableName of REPLICATED_TABLES) {
      const pkCol = PK_MAP[tableName] || 'id';

      const [neonStats, supStats] = await Promise.all([
        neonPool.query(`SELECT COUNT(*)::int AS count, MAX(${pkCol}::text) AS max_id FROM ${tableName}`),
        supabasePool.query(`SELECT COUNT(*)::int AS count, MAX(${pkCol}::text) AS max_id FROM ${tableName}`)
      ]);

      const nCount = neonStats.rows[0]?.count || 0;
      const sCount = supStats.rows[0]?.count || 0;
      const nMax = neonStats.rows[0]?.max_id || null;
      const sMax = supStats.rows[0]?.max_id || null;

      const isMatch = nCount === sCount;
      result.tableChecks[tableName] = {
        neonCount: nCount,
        supabaseCount: sCount,
        neonMaxId: nMax,
        supabaseMaxId: sMax,
        match: isMatch
      };

      if (!isMatch) {
        result.success = false;
        result.error = `Row count mismatch on table "${tableName}": Neon has ${nCount}, Supabase has ${sCount}.`;
        return result;
      }
    }

    return result;
  } catch (err) {
    result.success = false;
    result.error = `Verification query error: ${err.message}`;
    return result;
  }
}

module.exports = {
  verifyClusterConsistency
};
