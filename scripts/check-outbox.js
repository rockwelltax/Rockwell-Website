const fs = require('fs');
const dotenv = require('dotenv');
const { Pool } = require('pg');
const env = dotenv.parse(fs.readFileSync('.env', 'utf8'));

async function checkOutbox(name, url) {
  if (!url) return;
  const pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false } });
  try {
    const res = await pool.query("SELECT id, table_name, operation, record_id, status, error_message, created_at FROM ha_outbox ORDER BY id DESC LIMIT 10");
    console.log(name, 'outbox rows:', res.rows);
  } catch(e) {
    console.error(name, e.message);
  } finally {
    await pool.end();
  }
}
(async () => {
  await checkOutbox('DEV', env.DEV_DATABASE_URL);
  await checkOutbox('PROD', env.DATABASE_URL);
})();
