const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { HaDatabasePool } = require('./ha/ha-pool');

// Initialize central High Availability Database Pool & Query Router
const haPool = new HaDatabasePool();
haPool.start();

module.exports = {
  // Standard drop-in pg.Pool interface
  query: (text, params) => haPool.query(text, params),
  getClient: () => haPool.getClient(),
  pool: haPool.pool,
  isProduction: haPool.isProduction,

  // High Availability Management & Status APIs
  haPool,
  getHaStatus: (opts) => haPool.getHaStatus(opts),
  triggerHealthCheck: () => haPool.triggerHealthCheck(),
  syncPending: () => haPool.syncPending(),
  triggerFailover: (target, reason) => haPool.triggerFailover(target, reason),
  triggerFailback: () => haPool.triggerFailback(),
  close: () => haPool.end()
};
