#!/usr/bin/env node

/**
 * Verify Vercel Environment Variables Checklist
 * 
 * This script shows what environment variables are needed in Vercel
 * for the Rockwell admin system and HA database to work correctly.
 */

const requiredVars = [
  {
    name: 'ADMIN_SESSION_SECRET',
    description: '128-character hex string for session security',
    example: 'd6df98ec649f9dc814e81571931dfd7c335e9f7a31688377f65e0b4e169ea4f366943d2962b1bff32f04ae2201dc1e3fac0a36ccc0cda5e843648efd8862cd45',
    critical: true,
    category: 'Authentication'
  },
  {
    name: 'ADMIN_ALLOWED_EMAILS',
    description: 'Comma-separated list of authorized admin emails',
    example: 'kaelmendiola26@gmail.com,info@rockwelldigital.com,info@rockwelltaxdigital.com',
    critical: true,
    category: 'Authentication'
  },
  {
    name: 'NEON_DATABASE_URL',
    description: 'Primary database connection (pooled)',
    example: 'postgres://user:pass@ep-xxx.us-east-2.aws.neon.tech/dbname?sslmode=require',
    critical: true,
    category: 'Database (HA)'
  },
  {
    name: 'SUPABASE_DATABASE_URL',
    description: 'Secondary database connection (pooled)',
    example: 'postgres://postgres.xxx:pass@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require',
    critical: true,
    category: 'Database (HA)'
  },
  {
    name: 'RESEND_API_KEY',
    description: 'API key from resend.com for sending emails',
    example: 're_xxxxxxxxxxxxxxxxxxxx',
    critical: true,
    category: 'Email'
  },
  {
    name: 'FROM_EMAIL',
    description: 'Verified sender email address',
    example: 'noreply@rockwelltaxdigital.com',
    critical: true,
    category: 'Email'
  },
  {
    name: 'ADMIN_SYSTEM_FROM_EMAIL',
    description: 'Email address for admin system notifications',
    example: 'admin@rockwelltaxdigital.com',
    critical: true,
    category: 'Email'
  },
  {
    name: 'INQUIRY_NOTIFICATION_EMAIL',
    description: 'Where to send new inquiry notifications',
    example: 'info@rockwelltaxdigital.com',
    critical: true,
    category: 'Email'
  },
  {
    name: 'TURNSTILE_SITE_KEY',
    description: 'Cloudflare Turnstile site key (public)',
    example: '0x4AAAAAGgQQsEzvg9j17q9z0t',
    critical: false,
    category: 'CAPTCHA'
  },
  {
    name: 'TURNSTILE_SECRET_KEY',
    description: 'Cloudflare Turnstile secret key',
    example: '0x4AAAAAGgQTX48gjB_d7QBfF2vK29BkIg3QH',
    critical: false,
    category: 'CAPTCHA'
  },
  {
    name: 'TURNSTILE_ALLOWED_HOSTNAMES',
    description: 'Comma-separated hostnames for Turnstile',
    example: 'rockwelltaxdigital.com,www.rockwelltaxdigital.com',
    critical: false,
    category: 'CAPTCHA'
  },
  {
    name: 'NODE_ENV',
    description: 'Environment mode',
    example: 'production',
    critical: true,
    category: 'General'
  },
  {
    name: 'COMING_SOON_BLOCK_INQUIRIES',
    description: 'Block inquiries during coming soon phase',
    example: 'true',
    critical: false,
    category: 'General'
  }
];

console.log('\n╔════════════════════════════════════════════════════════════════╗');
console.log('║  Vercel Environment Variables Checklist - Rockwell Admin      ║');
console.log('╚════════════════════════════════════════════════════════════════╝\n');

console.log('Go to: https://vercel.com/dashboard');
console.log('→ Select your Rockwell project');
console.log('→ Settings → Environment Variables\n');

const categories = [...new Set(requiredVars.map(v => v.category))];

categories.forEach(category => {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  ${category}`);
  console.log('='.repeat(70));
  
  const varsInCategory = requiredVars.filter(v => v.category === category);
  
  varsInCategory.forEach(v => {
    const status = v.critical ? '🔴 CRITICAL' : '🟡 OPTIONAL';
    console.log(`\n${status} ${v.name}`);
    console.log(`   ${v.description}`);
    console.log(`   Example: ${v.example}`);
  });
});

console.log('\n' + '='.repeat(70));
console.log('\n📋 QUICK SETUP CHECKLIST:\n');

console.log('  1. ✅ Add ADMIN_SESSION_SECRET (from VERCEL-FIX-ADMIN-LOGIN.md)');
console.log('  2. ✅ Add SUPABASE_DATABASE_URL (from Supabase dashboard)');
console.log('  3. ✅ Verify all 13 variables are set');
console.log('  4. ✅ Select Production + Preview + Development for each');
console.log('  5. ✅ Click Save');
console.log('  6. ✅ Go to Deployments tab');
console.log('  7. ✅ Click ⋯ menu on latest deployment');
console.log('  8. ✅ Click Redeploy');
console.log('  9. ✅ Wait 1-2 minutes for deployment');
console.log('  10. ✅ Test admin login\n');

console.log('='.repeat(70));
console.log('\n🔑 TEST ADMIN ACCOUNTS:\n');

const adminAccounts = [
  { email: 'kaelmendiola26@gmail.com', password: 'admin123' },
  { email: 'info@rockwelldigital.com', password: '@rockwell2026' },
  { email: 'info@rockwelltaxdigital.com', password: '@rockwellADMIN2026' }
];

adminAccounts.forEach((account, idx) => {
  console.log(`  ${idx + 1}. Email: ${account.email}`);
  console.log(`     Password: ${account.password}\n`);
});

console.log('='.repeat(70));
console.log('\n✨ After redeploying, all 3 admin accounts should work!\n');
console.log('📖 Full guide: VERCEL-FIX-ADMIN-LOGIN.md\n');
