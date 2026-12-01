const bcrypt = require('bcryptjs');
const db = require('./lib/db');

const credentials = [
  { email: 'Kaelmendiola26@gmail.com', password: 'admin123' },
  { email: 'info@rockwelldigital.com', password: '@rockwell2026' },
  { email: 'info@rockwelltaxdigital.com', password: '@rockwellADMIN2026' }
];

async function checkPasswords() {
  try {
    const result = await db.query('SELECT email, password_hash FROM admin_users');
    
    for (const cred of credentials) {
      const user = result.rows.find(r => r.email.toLowerCase() === cred.email.toLowerCase());
      if (!user) {
        console.log(`❌ ${cred.email} - NOT FOUND in database`);
        continue;
      }
      
      if (!user.password_hash) {
        console.log(`❌ ${cred.email} - NO PASSWORD HASH stored`);
        continue;
      }

      const match = await bcrypt.compare(cred.password, user.password_hash);
      console.log(`${match ? '✅' : '❌'} ${cred.email} - Password "${cred.password}" is ${match ? 'CORRECT' : 'WRONG'}`);
    }

    await db.close();
  } catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
  }
}

checkPasswords();
