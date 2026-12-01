const fs = require('fs');
const dotenv = require('dotenv');
const { Pool } = require('pg');

const env = dotenv.parse(fs.readFileSync('.env', 'utf8'));

async function checkDb(name, url) {
  console.log(`\n=== Checking DB: ${name} ===`);
  if (!url) {
    console.log(`No URL configured for ${name}`);
    return;
  }
  const pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false } });
  try {
    const userRes = await pool.query('SELECT current_user, session_user');
    console.log('Current user:', userRes.rows[0]);

    const tablesRes = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name");
    console.log('Tables in public:', tablesRes.rows.map(r => r.table_name).join(', '));

    const triggersRes = await pool.query("SELECT trigger_name, event_object_table FROM information_schema.triggers WHERE trigger_schema = 'public' ORDER BY event_object_table");
    console.log('Triggers:', triggersRes.rows.map(t => `${t.event_object_table}.${t.trigger_name}`).join(', '));

    const permRes = await pool.query(`
      SELECT table_name, privilege_type 
      FROM information_schema.table_privileges 
      WHERE grantee = current_user AND table_name IN ('admin_sessions', 'login_rate_limits', 'ha_outbox', 'ha_sync_log', 'ha_cluster_state')
      ORDER BY table_name, privilege_type
    `);
    console.log('Privileges for current_user:', permRes.rows);

    const seqPermRes = await pool.query(`
      SELECT sequence_name, privilege_type 
      FROM information_schema.usage_privileges 
      WHERE grantee = current_user
    `).catch(() => ({ rows: [] }));
    console.log('Sequence usage privileges:', seqPermRes.rows);

  } catch (err) {
    console.error('Error:', err.message);
  } finally {
    await pool.end();
  }
}

(async () => {
  await checkDb('DEV (DEV_DATABASE_URL)', env.DEV_DATABASE_URL);
  await checkDb('DEV MIGRATION', env.DEV_MIGRATION_DATABASE_URL);
  await checkDb('PROD (DATABASE_URL)', env.DATABASE_URL);
  await checkDb('PROD MIGRATION', env.MIGRATION_DATABASE_URL);
  await checkDb('SUPABASE (SUPABASE_DATABASE_URL)', env.SUPABASE_DATABASE_URL);
})();
