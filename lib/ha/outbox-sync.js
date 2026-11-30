/**
 * Rockwell Tax & Digital Strategies Inc.
 * High Availability (HA) Transactional Outbox Synchronizer
 *
 * Reliably delivers change events from source database to target database with:
 * - Transactional outbox execution
 * - Idempotent upserts / deletes
 * - Sequence synchronization (setval)
 * - Deterministic conflict resolution (Last-Write-Wins)
 * - Outbox status tracking & audit logging
 */

const { REPLICATED_TABLES } = require('./schema');

// Primary key mappings for replicated tables
const PK_MAP = {
  inquiries: 'id',
  admin_users: 'id',
  password_resets: 'id',
  login_rate_limits: 'id',
  site_settings: 'key',
  inquiry_rate_limits: 'id',
  admin_sessions: 'session_id',
  security_audit_logs: 'id'
};

// Immutable append-only tables where existing rows should never be overwritten
const APPEND_ONLY_TABLES = new Set([
  'inquiry_rate_limits',
  'security_audit_logs'
]);

/**
 * Builds deterministic idempotent SQL for applying an outbox change to the target database
 */
function buildTargetApplySql(tableName, operation, payload) {
  const pkCol = PK_MAP[tableName] || 'id';

  if (operation === 'DELETE') {
    const pkVal = payload[pkCol];
    return {
      sql: `DELETE FROM ${tableName} WHERE ${pkCol} = $1`,
      params: [pkVal]
    };
  }

  // INSERT or UPDATE
  const cols = Object.keys(payload);
  if (cols.length === 0) return null;

  const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
  const values = cols.map((c) => {
    const v = payload[c];
    if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
      return JSON.stringify(v);
    }
    return v;
  });

  if (APPEND_ONLY_TABLES.has(tableName)) {
    return {
      sql: `INSERT INTO ${tableName} (${cols.join(', ')})
            VALUES (${placeholders})
            ON CONFLICT (${pkCol}) DO NOTHING`,
      params: values
    };
  }

  // Mutable table upsert with Last-Write-Wins conflict resolution
  const updateCols = cols.filter((c) => c !== pkCol);
  let conflictClause;

  if (updateCols.length > 0) {
    const updateSets = updateCols.map((c) => `${c} = EXCLUDED.${c}`).join(', ');
    const hasUpdatedAt = cols.includes('updated_at');

    if (hasUpdatedAt) {
      conflictClause = `DO UPDATE SET ${updateSets} WHERE ${tableName}.updated_at <= EXCLUDED.updated_at`;
    } else {
      conflictClause = `DO UPDATE SET ${updateSets}`;
    }
  } else {
    conflictClause = 'DO NOTHING';
  }

  const sql = `
    INSERT INTO ${tableName} (${cols.join(', ')})
    VALUES (${placeholders})
    ON CONFLICT (${pkCol})
    ${conflictClause}
  `;

  return { sql, params: values };
}

/**
 * Synchronizes pending outbox events from sourcePool to targetPool
 */
async function syncOutboxBatch({
  sourcePool,
  targetPool,
  sourceNode,
  targetNode,
  batchSize = 50,
  maxRetries = 5
}) {
  if (!sourcePool || !targetPool) {
    return { syncedCount: 0, errorCount: 0, remaining: 0 };
  }

  // 1. Fetch pending outbox records
  const outboxRes = await sourcePool.query(
    `SELECT id, event_id, table_name, operation, record_id, payload, retry_count
     FROM ha_outbox
     WHERE status = 'pending' AND retry_count < $1
     ORDER BY id ASC
     LIMIT $2`,
    [maxRetries, batchSize]
  );

  const events = outboxRes.rows;
  if (events.length === 0) {
    return { syncedCount: 0, errorCount: 0, remaining: 0 };
  }

  let syncedCount = 0;
  let errorCount = 0;

  for (const event of events) {
    let targetClient = null;
    let applySuccess = false;
    let errorMessage = null;

    try {
      targetClient = await targetPool.connect();
      await targetClient.query('BEGIN');
      // Set session variable so target's triggers do not re-capture replicated rows
      await targetClient.query("SET LOCAL ha.syncing = 'on'");

      const applyData = buildTargetApplySql(
        event.table_name,
        event.operation,
        event.payload
      );

      if (applyData) {
        await targetClient.query(applyData.sql, applyData.params);
      }

      // Synchronize sequence if serial primary key was inserted
      const pkCol = PK_MAP[event.table_name];
      if (pkCol === 'id' && event.operation !== 'DELETE') {
        await targetClient.query(
          `SELECT setval(
            pg_get_serial_sequence($1, 'id'),
            GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${event.table_name}), 1)
          )`,
          [event.table_name]
        ).catch(() => {});
      }

      // Record in target's sync log
      await targetClient.query(
        `INSERT INTO ha_sync_log
          (event_id, source_node, target_node, table_name, operation, record_id, status, details)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          event.event_id,
          sourceNode,
          targetNode,
          event.table_name,
          event.operation,
          event.record_id,
          'success',
          JSON.stringify({ syncedAt: new Date().toISOString() })
        ]
      ).catch(() => {});

      await targetClient.query('COMMIT');
      applySuccess = true;
    } catch (err) {
      if (targetClient) {
        await targetClient.query('ROLLBACK').catch(() => {});
      }
      errorMessage = err.message;
      errorCount += 1;
    } finally {
      if (targetClient && typeof targetClient.release === 'function') {
        targetClient.release();
      }
    }

    // Update outbox status on source database
    if (applySuccess) {
      await sourcePool.query(
        `UPDATE ha_outbox
         SET status = 'synced', synced_at = CURRENT_TIMESTAMP, error_message = NULL
         WHERE id = $1`,
        [event.id]
      ).catch(() => {});
      syncedCount += 1;
    } else {
      await sourcePool.query(
        `UPDATE ha_outbox
         SET retry_count = retry_count + 1,
             error_message = $2,
             status = CASE WHEN retry_count + 1 >= $3 THEN 'failed' ELSE 'pending' END
         WHERE id = $1`,
        [event.id, errorMessage, maxRetries]
      ).catch(() => {});
    }
  }

  // Check remaining count
  const remainingRes = await sourcePool.query(
    `SELECT COUNT(*)::int AS remaining FROM ha_outbox WHERE status = 'pending'`
  ).catch(() => ({ rows: [{ remaining: 0 }] }));

  return {
    syncedCount,
    errorCount,
    remaining: remainingRes.rows[0]?.remaining || 0
  };
}

/**
 * Gets outbox queue statistics for a given pool
 */
async function getOutboxStats(pool) {
  if (!pool) return { pending: 0, synced: 0, failed: 0, lastSync: null };
  try {
    const res = await pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
        COUNT(*) FILTER (WHERE status = 'synced')::int AS synced,
        COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
        MAX(synced_at) AS last_sync
      FROM ha_outbox
    `);
    const row = res.rows[0] || {};
    return {
      pending: row.pending || 0,
      synced: row.synced || 0,
      failed: row.failed || 0,
      lastSync: row.last_sync ? new Date(row.last_sync).toISOString() : null
    };
  } catch (_) {
    return { pending: 0, synced: 0, failed: 0, lastSync: null };
  }
}

module.exports = {
  syncOutboxBatch,
  getOutboxStats,
  buildTargetApplySql,
  PK_MAP
};
