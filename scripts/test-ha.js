#!/usr/bin/env node
/**
 * Rockwell Tax & Digital Strategies Inc.
 * Comprehensive Automated High Availability (HA) Database Test Suite
 *
 * Verifies all 6 mandatory HA scenarios against real PostgreSQL schemas & pools:
 *   Scenario A: Normal Operation (Continuous Replication & Idempotency)
 *   Scenario B: Neon Outage & Automatic Failover to Supabase
 *   Scenario C: Neon Recovery & Verified Failback to Neon
 *   Scenario D: Synchronization Failure, Retry & Zero Data Loss
 *   Scenario E: Both Databases Unavailable (Controlled Failure, No False ACK)
 *   Scenario F: Split-Brain Prevention & Deterministic Conflict Resolution
 */

const assert = require('assert');
const path = require('path');
const dotenv = require('dotenv');
const { Client, Pool } = require('pg');

const ROOT_DIR = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(ROOT_DIR, '.env') });

const { HaDatabasePool } = require('../lib/ha/ha-pool');
const { syncOutboxBatch, getOutboxStats } = require('../lib/ha/outbox-sync');
const { verifyClusterConsistency } = require('../lib/ha/verifier');
const { HA_SCHEMA_SQL, buildTriggersSql } = require('../lib/ha/schema');

const MIGRATION_URL = process.env.DEV_MIGRATION_DATABASE_URL || process.env.DATABASE_URL;

async function setupIsolatedTestSchema(client, schemaName) {
  await client.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
  await client.query(`CREATE SCHEMA ${schemaName}`);
  await client.query(`SET search_path TO ${schemaName}, public`);

  // Create base application tables in isolated schema
  await client.query(`
    CREATE TABLE inquiries (
      id SERIAL PRIMARY KEY,
      type VARCHAR(50) NOT NULL,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL,
      phone VARCHAR(50),
      service_requested VARCHAR(100),
      status VARCHAR(50) DEFAULT 'new',
      details JSONB DEFAULT '{}'::jsonb,
      ip_address VARCHAR(100),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      device_hash VARCHAR(128),
      risk_score INTEGER DEFAULT 0
    );

    CREATE TABLE admin_users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE password_resets (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) NOT NULL,
      code VARCHAR(10) NOT NULL,
      expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
      used BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      failed_attempts INTEGER DEFAULT 0
    );

    CREATE TABLE login_rate_limits (
      id SERIAL PRIMARY KEY,
      ip_address VARCHAR(100) NOT NULL,
      email VARCHAR(255),
      attempts INTEGER DEFAULT 1,
      locked_until TIMESTAMP WITH TIME ZONE,
      last_attempt TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE site_settings (
      key VARCHAR(50) PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE inquiry_rate_limits (
      id SERIAL PRIMARY KEY,
      inquiry_id INTEGER REFERENCES inquiries(id) ON DELETE SET NULL,
      ip_address VARCHAR(100) NOT NULL,
      device_hash VARCHAR(128) NOT NULL,
      fp_hash VARCHAR(128),
      email_normalized VARCHAR(255) NOT NULL,
      inquiry_type VARCHAR(50) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE admin_sessions (
      session_id UUID PRIMARY KEY,
      email VARCHAR(255) NOT NULL,
      token_hash VARCHAR(128) NOT NULL UNIQUE,
      csrf_token VARCHAR(128) NOT NULL,
      ip_address VARCHAR(100),
      user_agent TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE security_audit_logs (
      id BIGSERIAL PRIMARY KEY,
      event_type VARCHAR(80) NOT NULL,
      severity VARCHAR(20) NOT NULL DEFAULT 'info',
      actor_email VARCHAR(255),
      ip_address VARCHAR(100),
      device_hash VARCHAR(128),
      target_type VARCHAR(50),
      target_id VARCHAR(100),
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Apply HA Schema & CDC Triggers
  await client.query(HA_SCHEMA_SQL);
  await client.query(buildTriggersSql());
}

async function runHaTestSuite() {
  console.log('🧪 Rockwell High Availability (HA) Database Architecture Verification Suite');
  console.log('═══════════════════════════════════════════════════════════════════════════════\n');

  if (!MIGRATION_URL) {
    throw new Error('DEV_MIGRATION_DATABASE_URL or DATABASE_URL is required to run HA tests.');
  }

  // Provision two isolated real PostgreSQL schemas to act as Neon (Primary) and Supabase (Secondary)
  const masterClient = new Client({ connectionString: MIGRATION_URL, ssl: { rejectUnauthorized: false } });
  await masterClient.connect();

  console.log('  📦 Provisioning isolated test schemas: "ha_test_neon" & "ha_test_supabase"...');
  await setupIsolatedTestSchema(masterClient, 'ha_test_neon');
  await setupIsolatedTestSchema(masterClient, 'ha_test_supabase');
  await masterClient.end();

  // Create real connection pools configured with schema search_path
  const neonPool = new Pool({
    connectionString: MIGRATION_URL,
    ssl: { rejectUnauthorized: false },
    max: 5,
    options: '-c search_path=ha_test_neon,public'
  });

  const supabasePool = new Pool({
    connectionString: MIGRATION_URL,
    ssl: { rejectUnauthorized: false },
    max: 5,
    options: '-c search_path=ha_test_supabase,public'
  });

  // Initialize HA Database Pool
  const haPool = new HaDatabasePool();
  haPool.neonPool = neonPool;
  haPool.supabasePool = supabasePool;
  haPool.healthMonitor.setPools(neonPool, supabasePool);
  haPool.failoverManager.setPools(neonPool, supabasePool);
  haPool.healthMonitor.activeDatabase = 'neon';
  haPool.healthMonitor.nodes.neon.healthy = true;
  haPool.healthMonitor.nodes.supabase.healthy = true;

  try {
    // ══════════════════════════════════════════════════════════════
    // SCENARIO A: Normal Operation (Writes on Neon, Replicated to Supabase)
    // ══════════════════════════════════════════════════════════════
    console.log('  • Scenario A: Normal Operation (Continuous Sync & Idempotency) ...');

    // 1. Write an inquiry to Neon via HA Pool
    const insRes = await haPool.query(
      `INSERT INTO inquiries (type, name, email, phone, service_requested, details)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      ['w2_tax', 'Alice Normal', 'alice@test.com', '555-1234', 'W-2 Tax Return', JSON.stringify({ year: 2026 })]
    );
    const createdInquiry = insRes.rows[0];
    assert.ok(createdInquiry.id, 'Inquiry must have generated ID');

    // 2. Verify CDC trigger captured outbox event in Neon
    const neonOutboxRes = await neonPool.query(
      `SELECT * FROM ha_outbox WHERE table_name = 'inquiries' AND record_id = $1`,
      [String(createdInquiry.id)]
    );
    assert.strictEqual(neonOutboxRes.rows.length, 1, 'Trigger must have created 1 outbox record in Neon');
    assert.strictEqual(neonOutboxRes.rows[0].status, 'pending');

    // 3. Replicate to Supabase
    const syncRes = await syncOutboxBatch({
      sourcePool: neonPool,
      targetPool: supabasePool,
      sourceNode: 'neon',
      targetNode: 'supabase'
    });
    assert.strictEqual(syncRes.syncedCount, 1, 'Sync must report 1 record synced');

    // 4. Verify Supabase has the exact same record with identical ID
    const supInquiryRes = await supabasePool.query(
      `SELECT * FROM inquiries WHERE id = $1`,
      [createdInquiry.id]
    );
    assert.strictEqual(supInquiryRes.rows.length, 1, 'Supabase must have synchronized inquiry');
    assert.strictEqual(supInquiryRes.rows[0].email, 'alice@test.com');
    assert.strictEqual(supInquiryRes.rows[0].id, createdInquiry.id, 'ID must be preserved identically');

    // 5. Test idempotency: run sync again, ensure 0 duplicates
    const resyncRes = await syncOutboxBatch({
      sourcePool: neonPool,
      targetPool: supabasePool,
      sourceNode: 'neon',
      targetNode: 'supabase'
    });
    assert.strictEqual(resyncRes.syncedCount, 0, 'Resync must be idempotent with 0 pending');

    const supCountRes = await supabasePool.query(`SELECT COUNT(*)::int AS count FROM inquiries`);
    assert.strictEqual(supCountRes.rows[0].count, 1, 'No duplicate inquiries created');
    console.log('    ✅ PASS: Writes committed to Neon, replicated to Supabase with identical IDs and zero duplicates.');

    // ══════════════════════════════════════════════════════════════
    // SCENARIO B: Neon Goes Down & Automatic Failover to Supabase
    // ══════════════════════════════════════════════════════════════
    console.log('\n  • Scenario B: Neon Outage & Automatic Failover to Supabase ...');

    // Simulate Neon failure by executing failover
    await haPool.failoverManager.executeFailover('Simulated Neon connection failure');
    assert.strictEqual(haPool.healthMonitor.activeDatabase, 'supabase', 'Active DB must switch to Supabase');
    assert.strictEqual(haPool.healthMonitor.state, 'FAILOVER');

    // Create, update, and delete while operating on Supabase
    const supNewInquiry = await haPool.query(
      `INSERT INTO inquiries (type, name, email, phone, service_requested, details)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      ['1099_tax', 'Bob Downtime', 'bob@test.com', '555-9876', '1099 Self-Employed', JSON.stringify({ business: 'Tech LLC' })]
    );
    const downtimeInquiryId = supNewInquiry.rows[0].id;

    // Update existing inquiry on Supabase
    await haPool.query(
      `UPDATE inquiries SET status = 'reviewed' WHERE id = $1`,
      [createdInquiry.id]
    );

    // Verify Supabase captured changes in Supabase's outbox
    const supOutboxStats = await getOutboxStats(supabasePool);
    assert.ok(supOutboxStats.pending >= 2, 'Supabase outbox must hold pending changes made during downtime');
    console.log(`    ✅ PASS: Failover promoted Supabase. ${supOutboxStats.pending} change(s) written durably to Supabase.`);

    // ══════════════════════════════════════════════════════════════
    // SCENARIO C: Neon Recovers & Verified Failback
    // ══════════════════════════════════════════════════════════════
    console.log('\n  • Scenario C: Neon Recovers & Automatic Verified Failback ...');

    // Before failback, verify Supabase is STILL the active writer
    assert.strictEqual(haPool.healthMonitor.activeDatabase, 'supabase', 'Supabase must remain active during recovery');

    // Execute verified failback
    await haPool.failoverManager.executeFailback();

    // Verify active DB is now back to Neon
    assert.strictEqual(haPool.healthMonitor.activeDatabase, 'neon', 'Neon must be restored as primary');
    assert.strictEqual(haPool.healthMonitor.state, 'NORMAL');

    // Verify Bob Downtime was reverse-synchronized from Supabase to Neon
    const neonBobRes = await neonPool.query(`SELECT * FROM inquiries WHERE id = $1`, [downtimeInquiryId]);
    assert.strictEqual(neonBobRes.rows.length, 1, 'Neon must now contain inquiry created during downtime');
    assert.strictEqual(neonBobRes.rows[0].email, 'bob@test.com');

    // Verify update was also synchronized
    const neonAliceUpdated = await neonPool.query(`SELECT status FROM inquiries WHERE id = $1`, [createdInquiry.id]);
    assert.strictEqual(neonAliceUpdated.rows[0].status, 'reviewed', 'Neon must have synchronized updated status');

    // Run consistency verification
    const verifyRes = await verifyClusterConsistency(neonPool, supabasePool);
    assert.strictEqual(verifyRes.success, true, 'Verification must pass with 100% table and row count match');
    assert.strictEqual(verifyRes.pendingOutbox.supabase, 0, 'Supabase pending outbox must be 0');
    console.log('    ✅ PASS: Reverse sync delivered all downtime records. Cluster verified 100% consistent.');

    // ══════════════════════════════════════════════════════════════
    // SCENARIO D: Synchronization Failure & Safe Retry
    // ══════════════════════════════════════════════════════════════
    console.log('\n  • Scenario D: Synchronization Failure, Retry & Zero Data Loss ...');

    // Insert an item in Neon outbox
    await neonPool.query(`
      INSERT INTO ha_outbox (event_id, table_name, operation, record_id, payload, source_node, status)
      VALUES (gen_random_uuid(), 'inquiries', 'INSERT', '9999', '{"id": 9999, "type": "test", "name": "Fail Test", "email": "fail@test.com"}'::jsonb, 'neon', 'pending')
    `);

    // Simulate target error by pointing to null or closed target
    const mockClosedPool = {
      connect: async () => { throw new Error('Simulated network socket connection drop'); }
    };

    const failSync = await syncOutboxBatch({
      sourcePool: neonPool,
      targetPool: mockClosedPool,
      sourceNode: 'neon',
      targetNode: 'supabase'
    });

    assert.strictEqual(failSync.errorCount, 1, 'Sync error must be captured');
    const retryOutbox = await neonPool.query(`SELECT retry_count, status, error_message FROM ha_outbox WHERE record_id = '9999'`);
    assert.strictEqual(retryOutbox.rows[0].retry_count, 1, 'Retry count must be incremented');
    assert.strictEqual(retryOutbox.rows[0].status, 'pending', 'Status must remain pending for retry');
    assert.ok(retryOutbox.rows[0].error_message.includes('Simulated network'), 'Error message must be logged');

    // Now retry with real supabasePool: must succeed
    const retrySuccess = await syncOutboxBatch({
      sourcePool: neonPool,
      targetPool: supabasePool,
      sourceNode: 'neon',
      targetNode: 'supabase'
    });
    assert.strictEqual(retrySuccess.syncedCount, 1, 'Retry with healthy pool must succeed');
    await neonPool.query(`DELETE FROM inquiries WHERE id = 9999`);
    await supabasePool.query(`DELETE FROM inquiries WHERE id = 9999`);
    console.log('    ✅ PASS: Failed sync retained in pending queue, retry succeeded with zero data loss.');

    // ══════════════════════════════════════════════════════════════
    // SCENARIO E: Both Databases Fail (Controlled Errors, No False ACK)
    // ══════════════════════════════════════════════════════════════
    console.log('\n  • Scenario E: Both Databases Unavailable (Controlled Failure) ...');

    const degradedPool = new HaDatabasePool();
    degradedPool.neonPool = null;
    degradedPool.supabasePool = null;

    let caughtError = null;
    try {
      await degradedPool.query('INSERT INTO inquiries (type, name, email) VALUES (\'test\', \'Ghost\', \'ghost@test.com\')');
    } catch (err) {
      caughtError = err;
    }

    assert.ok(caughtError, 'Must throw error when both databases are unavailable');
    assert.ok(/No database pool is available/i.test(caughtError.message));
    console.log('    ✅ PASS: Controlled application error returned. No uncommitted writes acknowledged.');

    // ══════════════════════════════════════════════════════════════
    // SCENARIO F: Split-Brain Prevention & Deterministic Conflict Resolution
    // ══════════════════════════════════════════════════════════════
    console.log('\n  • Scenario F: Split-Brain Prevention & Deterministic Conflict Resolution ...');

    // Verify fence token monotonic increment
    const tokenBefore = haPool.healthMonitor.fenceToken;
    await haPool.failoverManager.executeFailover('Split brain test trigger');
    const tokenAfter = haPool.healthMonitor.fenceToken;
    assert.ok(tokenAfter > tokenBefore, 'Fence token must monotonically advance on state changes');

    // Test Last-Write-Wins conflict resolution rule:
    // Update same row on both nodes with different updated_at timestamps
    const oldTime = new Date(Date.now() - 60000).toISOString();
    const newTime = new Date().toISOString();

    await neonPool.query(
      `INSERT INTO site_settings (key, value, updated_at)
       VALUES ('publishing', $1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [JSON.stringify({ status: 'published', source: 'neon_new' }), newTime]
    );

    // Apply outbox event from Supabase having OLDER timestamp
    const olderSupabaseEvent = {
      event_id: '11111111-1111-1111-1111-111111111111',
      table_name: 'site_settings',
      operation: 'UPDATE',
      record_id: 'publishing',
      payload: {
        key: 'publishing',
        value: { status: 'coming_soon', source: 'supabase_old' },
        updated_at: oldTime
      }
    };

    const { buildTargetApplySql } = require('../lib/ha/outbox-sync');
    const applySql = buildTargetApplySql(olderSupabaseEvent.table_name, olderSupabaseEvent.operation, olderSupabaseEvent.payload);
    await neonPool.query(applySql.sql, applySql.params);

    // Verify newer value on Neon was PRESERVED (older update rejected by WHERE site_settings.updated_at <= EXCLUDED.updated_at)
    const preservedRes = await neonPool.query(`SELECT value FROM site_settings WHERE key = 'publishing'`);
    assert.strictEqual(preservedRes.rows[0].value.source, 'neon_new', 'Newer write must win over older update');
    console.log('    ✅ PASS: Split-brain fence token verified & Last-Write-Wins conflict resolution enforced.');

    console.log('\n🎉 ALL 6 HIGH AVAILABILITY ARCHITECTURE SCENARIOS PASSED!');
  } finally {
    // Cleanup isolated test schemas
    console.log('\n  🧹 Cleaning up test schemas and closing pools...');
    await haPool.end();
    if (!neonPool.ending && !neonPool.ended) await neonPool.end().catch(() => {});
    if (!supabasePool.ending && !supabasePool.ended) await supabasePool.end().catch(() => {});

    const cleanupClient = new Client({ connectionString: MIGRATION_URL, ssl: { rejectUnauthorized: false } });
    await cleanupClient.connect();
    await cleanupClient.query('DROP SCHEMA IF EXISTS ha_test_neon CASCADE');
    await cleanupClient.query('DROP SCHEMA IF EXISTS ha_test_supabase CASCADE');
    await cleanupClient.end();
    console.log('  ✅ Isolated test schemas cleaned up successfully.');
  }
}

runHaTestSuite().catch((err) => {
  console.error('\n❌ HA Test Suite Error:', err);
  process.exit(1);
});
