const fs = require('fs');
const dotenv = require('dotenv');
const { Pool } = require('pg');
const env = dotenv.parse(fs.readFileSync('.env', 'utf8'));

async function inspect(name, url) {
  if (!url) return;
  const pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false } });
  try {
    const privs = await pool.query("SELECT table_name, privilege_type FROM information_schema.table_privileges WHERE grantee = current_user ORDER BY table_name, privilege_type");
    console.log(name, 'privileges for current_user:');
    console.table(privs.rows);
  } catch(e) {
    console.error(name, e.message);
  } finally {
    await pool.end();
  }
}
(async () => {
  await inspect('DEV', env.DEV_DATABASE_URL);
  await inspect('PROD', env.DATABASE_URL);
})();
