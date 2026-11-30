module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const checks = {
    node_env: process.env.NODE_ENV || 'NOT SET',
    database_url_set: !!process.env.DATABASE_URL,
    database_url_preview: process.env.DATABASE_URL
      ? process.env.DATABASE_URL.replace(/:([^:@]{4})[^:@]*@/, ':****@').substring(0, 80)
      : 'NOT SET',
    admin_session_secret_set: !!process.env.ADMIN_SESSION_SECRET,
    admin_session_secret_length: (process.env.ADMIN_SESSION_SECRET || '').length,
    admin_allowed_emails_set: !!process.env.ADMIN_ALLOWED_EMAILS,
    admin_allowed_emails: process.env.ADMIN_ALLOWED_EMAILS || 'NOT SET',
    db_connect: null,
    db_error: null,
    admin_users_count: null,
  };

  // Test DB connection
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

  return res.status(200).json(checks);
};
