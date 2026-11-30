/**
 * Rockwell Tax & Digital Strategies Inc.
 * High Availability (HA) Configuration & Connection Resolution
 */

const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

// Ensure environment variables are loaded from root .env if not yet loaded
const rootEnvPath = path.resolve(__dirname, '..', '..', '.env');
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}

const isProduction = process.env.NODE_ENV === 'production';

function getNeonUrl() {
  if (process.env.NEON_DATABASE_URL) {
    return process.env.NEON_DATABASE_URL;
  }
  if (isProduction) {
    return process.env.DATABASE_URL || '';
  }
  return process.env.DEV_DATABASE_URL || process.env.DATABASE_URL || '';
}

function getSupabaseUrl() {
  if (process.env.SUPABASE_DATABASE_URL) {
    return process.env.SUPABASE_DATABASE_URL;
  }
  if (!isProduction && process.env.DEV_SUPABASE_DATABASE_URL) {
    return process.env.DEV_SUPABASE_DATABASE_URL;
  }
  return '';
}

const haConfig = {
  isProduction,
  neonUrl: getNeonUrl(),
  supabaseUrl: getSupabaseUrl(),

  // Probe & timing parameters
  healthCheckIntervalMs: parseInt(process.env.HA_HEALTH_CHECK_INTERVAL_MS || '5000', 10),
  healthCheckTimeoutMs: parseInt(process.env.HA_HEALTH_CHECK_TIMEOUT_MS || '2500', 10),
  consecutiveFailuresThreshold: parseInt(process.env.HA_FAILOVER_THRESHOLD || '2', 10),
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
  poolConnectionTimeoutMs: 5000,
  statementTimeoutMs: 8000
};

module.exports = {
  haConfig,
  getNeonUrl,
  getSupabaseUrl
};
