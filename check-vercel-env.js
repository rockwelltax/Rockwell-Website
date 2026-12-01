// Quick check - what does the auth handler actually throw?
process.env.DATABASE_URL = 'postgres://user:pass@db.example.com:5432/app'; // Simulate wrong Vercel env

const bcrypt = require('bcryptjs');

async function simulateVercelError() {
  try {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await pool.query('SELECT 1');
    console.log('Connected OK');
  } catch (err) {
    console.log('Connection error:', err.message);
    console.log('\nThis is exactly what Vercel gets when DATABASE_URL is wrong!');
    console.log('Fix: Set correct DATABASE_URL in Vercel env vars.');
  }
}

simulateVercelError();
