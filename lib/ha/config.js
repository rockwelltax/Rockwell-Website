/**
 * Rockwell Tax & Digital Strategies Inc.
 * High Availability (HA) Configuration & Connection Resolution
 */

const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

// Ensure environment variables are loaded from root .env if not yet loaded
// Only load .env file in non-production environments — in production (Vercel),
// env vars are injected directly and must not be overwritten by a local .env file.
const rootEnvPath = path.resolve(__dirname, '..', '..', '.env');
if (fs.existsSync(rootEnvPath) && process.env.NODE_ENV !== 'production') {
  dotenv.config({ path: rootEnvPath });
}

const isProduction = process.env.NODE_ENV === 'production';

function cleanConnectionString(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let str = raw.trim();
  if ((str.startsWith('"') && str.endsWith('"')) || (str.startsWith("'") && str.endsWith("'"))) {
    str = str.slice(1, -1).trim();
  }
  return str;
}

function isPlaceholderUrl(url) {
  if (!url) return true;
  return /ep-xxx|region\.aws\.neon\.tech|aws-0-region|postgres\.xxxxx|<neon-pooler-host>|<supabase-pooler|<dev-neon|<dev-supabase|\[YOUR-|your-password|<password>/i.test(url);
}

function pickFirstValidUrl(candidates) {
  for (const raw of candidates) {
    const cleaned = cleanConnectionString(raw);
    if (cleaned && !isPlaceholderUrl(cleaned)) {
      return cleaned;
    }
  }
  return '';
}

function getNeonUrl() {
  return pickFirstValidUrl([
    process.env.NEON_DATABASE_URL,
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.POSTGRES_PRISMA_URL,
    process.env.POSTGRES_URL_NON_POOLING,
    !isProduction ? process.env.DEV_DATABASE_URL : ''
  ]);
}

function getSupabaseUrl() {
  const url = pickFirstValidUrl([
    process.env.SUPABASE_DATABASE_URL,
    !isProduction ? process.env.DEV_SUPABASE_DATABASE_URL : ''
  ]);
  if (!url) return '';
  // Decode %24 → $ so pg can authenticate correctly
  let decoded = url.replace(/%24/gi, '$');
  // pg-connection-string treats sslmode=require as verify-full unless uselibpqcompat=true,
  // which causes SELF_SIGNED_CERT_IN_CHAIN on Supabase pooler/direct certs.
  if (/sslmode=require/i.test(decoded) && !/uselibpqcompat=/i.test(decoded)) {
    decoded = decoded + (decoded.includes('?') ? '&' : '?') + 'uselibpqcompat=true';
  }
  return decoded;
}

const haConfig = {
  isProduction,
  neonUrl: getNeonUrl(),
  supabaseUrl: getSupabaseUrl(),

  // Probe & timing parameters - tuned for serverless scale-to-zero wake-up tolerance
  healthCheckIntervalMs: parseInt(process.env.HA_HEALTH_CHECK_INTERVAL_MS || '5000', 10),
  healthCheckTimeoutMs: parseInt(process.env.HA_HEALTH_CHECK_TIMEOUT_MS || '6000', 10),
  consecutiveFailuresThreshold: parseInt(process.env.HA_FAILOVER_THRESHOLD || '3', 10),
  consecutiveRecoveryThreshold: parseInt(process.env.HA_RECOVERY_THRESHOLD || '2', 10),

  // Synchronization parameters
  syncIntervalMs: parseInt(process.env.HA_SYNC_INTERVAL_MS || '2000', 10),
  syncBatchSize: parseInt(process.env.HA_SYNC_BATCH_SIZE || '50', 10),
  syncMaxRetries: parseInt(process.env.HA_SYNC_MAX_RETRIES || '5', 10),

  // Failback stabilization (hold-down) delay in ms
  failbackHoldDownMs: parseInt(process.env.HA_FAILBACK_HOLD_DOWN_MS || '5000', 10),

  // Pool options
  poolMax: parseInt(process.env.HA_POOL_MAX || '10', 10),
  poolIdleTimeoutMs: 30000,
  poolConnectionTimeoutMs: 10000,
  statementTimeoutMs: 10000
};

module.exports = {
  haConfig,
  getNeonUrl,
  getSupabaseUrl
};
