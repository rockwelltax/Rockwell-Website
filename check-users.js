const db = require('./lib/db');

async function checkUsers() {
  try {
    const result = await db.query('SELECT email, created_at FROM admin_users ORDER BY created_at');
    console.log('Admin users in database:');
    result.rows.forEach(u => {
      console.log(`  - ${u.email} (created: ${u.created_at})`);
    });
    await db.close();
  } catch (err) {
    console.error('Error:', err.message);
    await db.close();
    process.exit(1);
  }
}

checkUsers();
