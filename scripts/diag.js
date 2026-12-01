const fs = require('fs');
const dotenv = require('dotenv');

const env = dotenv.parse(fs.readFileSync('.env', 'utf8'));

// Test 1: with DEV_DATABASE_URL
async function runTest(envTarget) {
  console.log(`\n=== Testing Login Handler with target: ${envTarget} ===`);
  process.env.NODE_ENV = envTarget === 'prod' ? 'production' : 'development';

  // Clear require caches
  Object.keys(require.cache).forEach(k => {
    if (k.includes('rockwell_website')) delete require.cache[k];
  });

  const authHandler = require('../api/auth');

  const req = {
    method: 'POST',
    query: { action: 'login' },
    body: {
      email: 'info@rockwelltaxdigital.com',
      password: 'wrong_password_test_123'
    },
    headers: {
      'user-agent': 'test-agent'
    },
    socket: { remoteAddress: '127.0.0.1' }
  };

  let status = 0;
  let body = null;
  const res = {
    status: (c) => {
      status = c;
      return {
        json: (b) => { body = b; }
      };
    },
    setHeader: () => {},
    getHeader: () => null
  };

  await authHandler(req, res);
  console.log(`Result: status=${status}`, body);

  const db = require('../lib/db');
  await db.close();
}

(async () => {
  await runTest('dev');
  await runTest('prod');
})().catch(console.error);
