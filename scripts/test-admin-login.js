#!/usr/bin/env node
/**
 * Test Admin Login for All 3 Accounts
 */

const https = require('https');

const PROD_URL = process.env.PROD_URL || 'https://rockwellwebsite.vercel.app';

const accounts = [
  { email: 'kaelmendiola26@gmail.com', password: 'admin123' },
  { email: 'info@rockwelldigital.com', password: '@rockwell2026' },
  { email: 'info@rockwelltaxdigital.com', password: '@rockwellADMIN2026' }
];

function makeRequest(url, options, postData) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, body: data });
        }
      });
    });
    
    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

async function testLogin(email, password) {
  console.log(`\nTesting: ${email}`);
  console.log('─'.repeat(60));
  
  try {
    // Step 1: Try to login
    const loginData = JSON.stringify({ email, password });
    const loginRes = await makeRequest(`${PROD_URL}/api/auth?action=login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(loginData)
      }
    }, loginData);
    
    console.log(`Status: ${loginRes.status}`);
    
    if (loginRes.status === 200) {
      console.log(`✅ LOGIN SUCCESS`);
      
      // Check if session cookie is set
      const setCookie = loginRes.headers['set-cookie'];
      if (setCookie && setCookie.some(c => c.includes('rockwell_admin_session'))) {
        console.log(`✅ Session cookie set`);
      } else {
        console.log(`⚠️  No session cookie found`);
      }
      
      if (loginRes.body.csrfToken) {
        console.log(`✅ CSRF token received`);
      }
      
      return { success: true, error: null };
      
    } else if (loginRes.status === 500) {
      console.log(`❌ INTERNAL SERVER ERROR`);
      console.log(`Error: ${loginRes.body.error || 'Unknown error'}`);
      return { success: false, error: 'Internal server error (likely missing ADMIN_SESSION_SECRET)' };
      
    } else if (loginRes.status === 401) {
      console.log(`❌ AUTHENTICATION FAILED`);
      console.log(`Error: ${loginRes.body.error || 'Invalid credentials'}`);
      return { success: false, error: 'Invalid credentials or not in ADMIN_ALLOWED_EMAILS' };
      
    } else if (loginRes.status === 429) {
      console.log(`⚠️  RATE LIMITED`);
      console.log(`Error: ${loginRes.body.error || 'Too many attempts'}`);
      return { success: false, error: 'Rate limited - wait and try again' };
      
    } else {
      console.log(`❌ UNEXPECTED STATUS: ${loginRes.status}`);
      console.log(`Response:`, loginRes.body);
      return { success: false, error: `HTTP ${loginRes.status}` };
    }
    
  } catch (err) {
    console.log(`❌ REQUEST FAILED: ${err.message}`);
    return { success: false, error: err.message };
  }
}

async function main() {
  console.log('\n🔐 Testing Admin Login on Production');
  console.log(`URL: ${PROD_URL}/admin`);
  console.log('═'.repeat(60));
  
  const results = [];
  
  for (const account of accounts) {
    const result = await testLogin(account.email, account.password);
    results.push({ email: account.email, ...result });
  }
  
  console.log('\n═'.repeat(60));
  console.log('   SUMMARY');
  console.log('═'.repeat(60));
  
  results.forEach((r, i) => {
    const icon = r.success ? '✅' : '❌';
    console.log(`${icon} ${i + 1}. ${r.email}`);
    if (!r.success) {
      console.log(`   Error: ${r.error}`);
    }
  });
  
  const allSuccess = results.every(r => r.success);
  
  console.log('\n' + '═'.repeat(60));
  if (allSuccess) {
    console.log('🎉 ALL ADMIN ACCOUNTS CAN LOGIN SUCCESSFULLY!');
  } else {
    console.log('⚠️  SOME ADMIN ACCOUNTS CANNOT LOGIN');
    console.log('\nCommon Issues:');
    console.log('  1. Missing ADMIN_SESSION_SECRET in Vercel');
    console.log('  2. Missing ADMIN_ALLOWED_EMAILS in Vercel');
    console.log('  3. Database connection issue');
    console.log('\nFix:');
    console.log('  1. Add ADMIN_SESSION_SECRET to Vercel (128 hex chars)');
    console.log('  2. Ensure ADMIN_ALLOWED_EMAILS includes all 3 emails');
    console.log('  3. Redeploy after adding environment variables');
  }
  console.log('═'.repeat(60) + '\n');
  
  process.exit(allSuccess ? 0 : 1);
}

main();
