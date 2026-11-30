/**
 * Rockwell Tax & Digital Strategies Inc.
 * High Availability (HA) Database Schema & Change Capture Triggers
 *
 * Provides transactional outbox tables, sync logging, cluster state,
 * and database-level PL/pgSQL triggers for zero-loss bidirectional replication.
 */

const HA_SCHEMA_SQL = `
-- 1. Cluster State & Split-Brain Fencing Table
CREATE TABLE IF NOT EXISTS ha_cluster_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  active_database VARCHAR(20) NOT NULL DEFAULT 'neon',
  fence_token BIGINT NOT NULL DEFAULT 1,
  state VARCHAR(30) NOT NULL DEFAULT 'NORMAL', -- 'NORMAL', 'FAILOVER', 'RECOVERING', 'FAILBACK'
  last_heartbeat TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO ha_cluster_state (id, active_database, fence_token, state)
VALUES (1, 'neon', 1, 'NORMAL')
ON CONFLICT (id) DO NOTHING;

-- 2. Transactional Outbox Table
CREATE TABLE IF NOT EXISTS ha_outbox (
  id BIGSERIAL PRIMARY KEY,
  event_id UUID NOT NULL UNIQUE,
  table_name VARCHAR(80) NOT NULL,
  operation VARCHAR(10) NOT NULL, -- 'INSERT', 'UPDATE', 'DELETE'
  record_id VARCHAR(100) NOT NULL,
  payload JSONB NOT NULL,
  source_node VARCHAR(20) NOT NULL, -- 'neon' or 'supabase'
  status VARCHAR(20) NOT NULL DEFAULT 'pending', -- 'pending', 'processing', 'synced', 'failed'
  retry_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  synced_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ha_outbox_status_created ON ha_outbox (status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_ha_outbox_source_status ON ha_outbox (source_node, status);
CREATE INDEX IF NOT EXISTS idx_ha_outbox_table_rec ON ha_outbox (table_name, record_id);

-- 3. High Availability Sync & Audit Log
CREATE TABLE IF NOT EXISTS ha_sync_log (
  id BIGSERIAL PRIMARY KEY,
  event_id UUID NOT NULL,
  source_node VARCHAR(20) NOT NULL,
  target_node VARCHAR(20) NOT NULL,
  table_name VARCHAR(80) NOT NULL,
  operation VARCHAR(10) NOT NULL,
  record_id VARCHAR(100) NOT NULL,
  status VARCHAR(20) NOT NULL, -- 'success', 'conflict_resolved', 'failed'
  details JSONB DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ha_sync_log_created ON ha_sync_log (synced_at DESC);
CREATE INDEX IF NOT EXISTS idx_ha_sync_log_table ON ha_sync_log (table_name, synced_at DESC);

-- 4. Unified Outbox Change Data Capture (CDC) Trigger Function
CREATE OR REPLACE FUNCTION ha_outbox_capture_trigger()
RETURNS TRIGGER AS $$
DECLARE
  v_rec_id TEXT;
  v_payload JSONB;
  v_op TEXT;
  v_source TEXT;
  v_is_syncing TEXT;
BEGIN
  -- Replicator suppression check: prevents feedback loops when syncing records
  BEGIN
    v_is_syncing := current_setting('ha.syncing', true);
  EXCEPTION WHEN OTHERS THEN
    v_is_syncing := NULL;
  END;

  IF v_is_syncing = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_op := TG_OP;

  -- Determine source node from current_setting or default to neon
  BEGIN
    v_source := current_setting('ha.current_node', true);
  EXCEPTION WHEN OTHERS THEN
    v_source := NULL;
  END;

  IF v_source IS NULL OR v_source = '' THEN
    v_source := 'neon';
  END IF;

  IF v_op = 'DELETE' THEN
    v_payload := to_jsonb(OLD);
    IF TG_TABLE_NAME = 'site_settings' THEN
      v_rec_id := OLD.key;
    ELSIF TG_TABLE_NAME = 'admin_sessions' THEN
      v_rec_id := OLD.session_id::TEXT;
    ELSE
      v_rec_id := OLD.id::TEXT;
    END IF;
  ELSE
    v_payload := to_jsonb(NEW);
    IF TG_TABLE_NAME = 'site_settings' THEN
      v_rec_id := NEW.key;
    ELSIF TG_TABLE_NAME = 'admin_sessions' THEN
      v_rec_id := NEW.session_id::TEXT;
    ELSE
      v_rec_id := NEW.id::TEXT;
    END IF;
  END IF;

  INSERT INTO ha_outbox (
    event_id,
    table_name,
    operation,
    record_id,
    payload,
    source_node,
    status
  ) VALUES (
    gen_random_uuid(),
    TG_TABLE_NAME,
    v_op,
    v_rec_id,
    v_payload,
    v_source,
    'pending'
  );

  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;
`;

// Replicated application tables
const REPLICATED_TABLES = [
  'inquiries',
  'admin_users',
  'password_resets',
  'login_rate_limits',
  'site_settings',
  'inquiry_rate_limits',
  'admin_sessions',
  'security_audit_logs'
];

/**
 * Builds idempotent DDL trigger creation SQL for all replicated tables
 */
function buildTriggersSql() {
  return REPLICATED_TABLES.map((tableName) => `
    DROP TRIGGER IF EXISTS trg_ha_outbox_${tableName} ON ${tableName};
    CREATE TRIGGER trg_ha_outbox_${tableName}
      AFTER INSERT OR UPDATE OR DELETE ON ${tableName}
      FOR EACH ROW EXECUTE FUNCTION ha_outbox_capture_trigger();
  `).join('\n');
}

/**
 * Applies the entire HA schema and triggers to a pg client or pool
 */
async function applyHaSchema(client) {
  await client.query('BEGIN');
  try {
    await client.query(HA_SCHEMA_SQL);
    await client.query(buildTriggersSql());
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

module.exports = {
  HA_SCHEMA_SQL,
  REPLICATED_TABLES,
  buildTriggersSql,
  applyHaSchema
};
