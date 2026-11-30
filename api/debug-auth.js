module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const db = require('../lib/db');

  const checks = {
    node_env: process.env.NODE_ENV || 'NOT SET',
    database_url_set: !!process.env.DATABASE_URL,
    neon_database_url_set: !!process.env.NEON_DATABASE_URL,
    supabase_database_url_set: !!process.env.SUPABASE_DATABASE_URL,
    database_url_preview: process.env.DATABASE_URL
      ? process.env.DATABASE_URL.replace(/:([^:@]{4})[^:@]*@/, ':****@').substring(0, 80)
      : 'NOT SET',
    neon_url_preview: process.env.NEON_DATABASE_URL
      ? process.env.NEON_DATABASE_URL.replace(/:([^:@]{4})[^:@]*@/, ':****@').substring(0, 80)
      : 'NOT SET',
    admin_session_secret_set: !!process.env.ADMIN_SESSION_SECRET,
    admin_session_secret_length: (process.env.ADMIN_SESSION_SECRET || '').length,
    admin_allowed_emails_set: !!process.env.ADMIN_ALLOWED_EMAILS,
    admin_allowed_emails: process.env.ADMIN_ALLOWED_EMAILS || 'NOT SET',
    db_connect: null,
    db_error: null,
    ha_db_connect: null,
    ha_db_error: null,
    ha_active_db: db.haPool?.healthMonitor?.activeDatabase || 'unknown',
    ha_neon_configured: Boolean(db.haPool?.neonPool),
    ha_supabase_configured: Boolean(db.haPool?.supabasePool),
    admin_users_count: null,
  };

  // Test direct DB connection
  try {
    const { Pool } = require('pg');
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 5000,
    });
    const result = await pool.query('SELECT COUNT(*) as cnt FROM admin_users');
    checks.db_connect = 'SUCCESS';
    checks.admin_users_count = result.rows[0].cnt;
    await pool.end();
  } catch (err) {
    checks.db_connect = 'FAILED';
    checks.db_error = err.message;
  }

  // Test HA db.query
  try {
    const haRes = await db.query('SELECT COUNT(*) as cnt FROM site_settings');
    checks.ha_db_connect = 'SUCCESS';
    checks.site_settings_count = haRes.rows[0].cnt;
  } catch (err) {
    checks.ha_db_connect = 'FAILED';
    checks.ha_db_error = err.message;
  }

  return res.status(200).json(checks);
};
