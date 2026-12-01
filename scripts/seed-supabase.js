#!/usr/bin/env node
/**
 * Rockwell Tax & Digital Strategies Inc.
 * One-time Supabase Seed Script
 *
 * Copies existing data from Neon (primary) to Supabase (standby)
 * so the HA system starts with both databases in sync.
 *
 * Usage:
 *   node scripts/seed-supabase.js
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const ROOT_DIR = path.resolve(__dirname, '..');
const env = dotenv.parse(fs.readFileSync(path.join(ROOT_DIR, '.env'), 'utf8'));

// Tables to seed, in dependency order (no FK violations)
const TABLES = [
  { name: 'admin_users',          pk: 'id',         seq: 'admin_users_id_seq' },
  { name: 'inquiries',            pk: 'id',         seq: 'inquiries_id_seq' },
  { name: 'inquiry_rate_limits',  pk: 'id',         seq: 'inquiry_rate_limits_id_seq' },
  { name: 'admin_sessions',       pk: 'session_id', seq: null },
  { name: 'password_resets',      pk: 'id',         seq: 'password_resets_id_seq' },
  { name: 'login_rate_limits',    pk: 'id',         seq: 'login_rate_limits_id_seq' },
  { name: 'site_settings',        pk: 'key',        seq: null },
  { name: 'security_audit_logs',  pk: 'id',         seq: 'security_audit_logs_id_seq' },
];

async function seedSupabase() {
  console.log('🌱 Supabase Initial Seed — copying data from Neon...\n');

  const neon = new Client({
    connectionString: env.MIGRATION_DATABASE_URL,
    ssl: { rejectUnauthorized: false }
  });

  const supa = new Client({
    connectionString: env.SUPABASE_DATABASE_URL,
    ssl: { rejectUnauthorized: false }
  });

  await neon.connect();
  await supa.connect();

  try {
    for (const table of TABLES) {
      const { rows } = await neon.query(`SELECT * FROM ${table.name} ORDER BY 1`);

      if (rows.length === 0) {
        console.log(`  ⏭  ${table.name}: empty, skipping`);
        continue;
      }

      const cols = Object.keys(rows[0]);
      let upserted = 0;

      await supa.query('BEGIN');
      try {
        for (const row of rows) {
          const values = cols.map((c) => row[c]);
          const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
          const updateSet = cols
            .filter((c) => c !== table.pk)
            .map((c) => `${c} = EXCLUDED.${c}`)
            .join(', ');

          const sql = updateSet
            ? `INSERT INTO ${table.name} (${cols.join(', ')}) VALUES (${placeholders})
               ON CONFLICT (${table.pk}) DO UPDATE SET ${updateSet}`
            : `INSERT INTO ${table.name} (${cols.join(', ')}) VALUES (${placeholders})
               ON CONFLICT (${table.pk}) DO NOTHING`;

          await supa.query(sql, values);
          upserted++;
        }

        // Sync the sequence so next INSERT doesn't collide
        if (table.seq) {
          await supa.query(`SELECT setval('${table.seq}', (SELECT COALESCE(MAX(${table.pk}), 0) FROM ${table.name}), true)`);
        }

        await supa.query('COMMIT');
        console.log(`  ✅ ${table.name}: ${upserted} row(s) synced`);
      } catch (err) {
        await supa.query('ROLLBACK');
        throw err;
      }
    }

    console.log('\n🎉 Seed complete! Supabase is now in sync with Neon.');
    console.log('   The HA system will keep it in sync going forward.\n');
  } finally {
    await neon.end();
    await supa.end();
  }
}

seedSupabase().catch((err) => {
  console.error('\n❌ Seed failed:', err.message);
  process.exit(1);
});
