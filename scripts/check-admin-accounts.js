#!/usr/bin/env node
/**
 * Check and Setup Admin Accounts
 */

const db = require('../lib/db');
const bcrypt = require('bcryptjs');

const expectedAccounts = [
  { email: 'kaelmendiola26@gmail.com', password: 'admin123' },
  { email: 'info@rockwelldigital.com', password: '@rockwell2026' },
  { email: 'info@rockwelltaxdigital.com', password: '@rockwellADMIN2026' }
];

async function checkAdminAccounts() {
  console.log('🔍 Checking Admin Accounts...\n');
  
  try {
    // Check existing accounts
    const result = await db.query('SELECT email, password_hash, created_at FROM admin_users ORDER BY created_at');
    
    console.log('════════════════════════════════════════');
    console.log('   CURRENT ADMIN ACCOUNTS IN DATABASE');
    console.log('════════════════════════════════════════\n');
    
    if (result.rows.length === 0) {
      console.log('❌ NO ADMIN ACCOUNTS FOUND!\n');
    } else {
      result.rows.forEach((row, i) => {
        console.log(`${i + 1}. ${row.email}`);
        console.log(`   Created: ${row.created_at}`);
        console.log(`   Password Hash: ${row.password_hash.substring(0, 20)}...`);
        console.log('');
      });
    }
    
    console.log('════════════════════════════════════════');
    console.log('   EXPECTED ADMIN ACCOUNTS');
    console.log('════════════════════════════════════════\n');
    
    const missing = [];
    const wrongPassword = [];
    
    for (const account of expectedAccounts) {
      const existing = result.rows.find(r => r.email.toLowerCase() === account.email.toLowerCase());
      
      if (existing) {
        const matches = await bcrypt.compare(account.password, existing.password_hash);
        if (matches) {
          console.log(`✅ ${account.email} - EXISTS & PASSWORD CORRECT`);
        } else {
          console.log(`⚠️  ${account.email} - EXISTS BUT PASSWORD WRONG`);
          console.log(`   Need to update password to: ${account.password}`);
          wrongPassword.push(account);
        }
      } else {
        console.log(`❌ ${account.email} - MISSING`);
        console.log(`   Need to create with password: ${account.password}`);
        missing.push(account);
      }
    }
    
    console.log('');
    
    // Check ADMIN_ALLOWED_EMAILS
    console.log('════════════════════════════════════════');
    console.log('   ADMIN_ALLOWED_EMAILS CHECK');
    console.log('════════════════════════════════════════\n');
    
    const allowedEmails = process.env.ADMIN_ALLOWED_EMAILS || '';
    console.log('Current value:', allowedEmails || '(empty)');
    
    const expectedEmails = expectedAccounts.map(a => a.email).join(',');
    console.log('Expected value:', expectedEmails);
    
    const allIncluded = expectedAccounts.every(a => 
      allowedEmails.toLowerCase().includes(a.email.toLowerCase())
    );
    
    if (allIncluded) {
      console.log('\n✅ All admin emails are in ADMIN_ALLOWED_EMAILS');
    } else {
      console.log('\n⚠️  Some admin emails are MISSING from ADMIN_ALLOWED_EMAILS');
      console.log('   Update to:', expectedEmails);
    }
    
    console.log('');
    
    return { missing, wrongPassword };
    
  } catch (err) {
    console.error('❌ Error:', err.message);
    throw err;
  }
}

async function createMissingAccounts(missing) {
  if (missing.length === 0) {
    console.log('No missing accounts to create.\n');
    return;
  }
  
  console.log('════════════════════════════════════════');
  console.log('   CREATING MISSING ACCOUNTS');
  console.log('════════════════════════════════════════\n');
  
  for (const account of missing) {
    console.log(`Creating: ${account.email}...`);
    const salt = await bcrypt.genSalt(12);
    const hash = await bcrypt.hash(account.password, salt);
    
    await db.query(
      'INSERT INTO admin_users (email, password_hash) VALUES ($1, $2)',
      [account.email, hash]
    );
    
    console.log(`✅ Created: ${account.email}\n`);
  }
}

async function updateWrongPasswords(wrongPassword) {
  if (wrongPassword.length === 0) {
    console.log('No passwords need updating.\n');
    return;
  }
  
  console.log('════════════════════════════════════════');
  console.log('   UPDATING PASSWORDS');
  console.log('════════════════════════════════════════\n');
  
  for (const account of wrongPassword) {
    console.log(`Updating password for: ${account.email}...`);
    const salt = await bcrypt.genSalt(12);
    const hash = await bcrypt.hash(account.password, salt);
    
    await db.query(
      'UPDATE admin_users SET password_hash = $1, updated_at = NOW() WHERE LOWER(email) = LOWER($2)',
      [hash, account.email]
    );
    
    console.log(`✅ Updated: ${account.email}\n`);
  }
}

async function main() {
  try {
    const { missing, wrongPassword } = await checkAdminAccounts();
    
    if (missing.length > 0 || wrongPassword.length > 0) {
      console.log('════════════════════════════════════════');
      console.log('   FIX ISSUES? (Y/N)');
      console.log('════════════════════════════════════════\n');
      console.log('Would create/update:', [...missing, ...wrongPassword].map(a => a.email).join(', '));
      console.log('\nRun with --fix flag to apply changes:');
      console.log('  node scripts/check-admin-accounts.js --fix\n');
      
      if (process.argv.includes('--fix')) {
        await createMissingAccounts(missing);
        await updateWrongPasswords(wrongPassword);
        console.log('🎉 All admin accounts are now configured correctly!\n');
      }
    } else {
      console.log('🎉 All admin accounts are configured correctly!\n');
    }
    
  } catch (err) {
    console.error('❌ Failed:', err.message);
    process.exit(1);
  } finally {
    await db.close();
  }
}

main();
