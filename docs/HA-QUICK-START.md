# Rockwell HA Database - Quick Start Guide

## Overview

The Rockwell Website uses a **High Availability (HA) database cluster** with automatic failover between Neon (primary) and Supabase (secondary) PostgreSQL databases.

---

## Architecture Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                     APPLICATION LAYER                        │
│                                                              │
│  ┌────────────────────────────────────────────────────┐    │
│  │            HaDatabasePool (lib/ha/ha-pool.js)      │    │
│  │                                                     │    │
│  │  • Drop-in replacement for pg.Pool                 │    │
│  │  • Automatic query routing                         │    │
│  │  • Health monitoring                               │    │
│  │  • Background synchronization                      │    │
│  └────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────┘
                            │
            ┌───────────────┴───────────────┐
            │                               │
            ▼                               ▼
┌───────────────────────┐       ┌───────────────────────┐
│   NEON POSTGRESQL     │       │  SUPABASE POSTGRESQL  │
│    (Primary DB)       │       │   (Secondary DB)      │
│                       │       │                       │
│  • Normal Ops: ACTIVE │       │  • Normal Ops: SYNCED │
│  • Failure: OFFLINE   │       │  • Failure: ACTIVE    │
│  • Recovery: ACTIVE   │       │  • Recovery: SYNCED   │
│                       │       │                       │
│  ┌─────────────────┐ │       │  ┌─────────────────┐ │
│  │  Application    │ │       │  │  Application    │ │
│  │  Tables         │ │       │  │  Tables         │ │
│  │  • inquiries    │ │       │  │  • inquiries    │ │
│  │  • admin_users  │ │       │  │  • admin_users  │ │
│  │  • ...          │ │       │  │  • ...          │ │
│  └─────────────────┘ │       │  └─────────────────┘ │
│                       │       │                       │
│  ┌─────────────────┐ │       │  ┌─────────────────┐ │
│  │  HA Tables      │ │       │  │  HA Tables      │ │
│  │  • ha_outbox    │ │       │  │  • ha_outbox    │ │
│  │  • ha_sync_log  │ │       │  │  • ha_sync_log  │ │
│  │  • ha_cluster...│ │       │  │  • ha_cluster...│ │
│  └─────────────────┘ │       │  └─────────────────┘ │
│                       │       │                       │
│  ┌─────────────────┐ │       │  ┌─────────────────┐ │
│  │  CDC Triggers   │ │       │  │  CDC Triggers   │ │
│  │  (Capture       │ │       │  │  (Capture       │ │
│  │   Changes)      │ │       │  │   Changes)      │ │
│  └─────────────────┘ │       │  └─────────────────┘ │
└───────────────────────┘       └───────────────────────┘
            │                               ▲
            │      Background Sync          │
            └───────────────►───────────────┘
                   (Every 2 seconds)
```

---

## Operational States

### Normal Operation (Neon Active)

```
┌──────────────────────────────────────────────────────┐
│  1. Application writes to Neon                       │
│  2. CDC trigger captures change in ha_outbox         │
│  3. Background sync replicates to Supabase (2s lag)  │
│  4. Supabase stays synchronized                      │
└──────────────────────────────────────────────────────┘

Active DB: Neon
State: NORMAL
Fence Token: N
```

### Failover (Neon Down, Supabase Active)

```
┌──────────────────────────────────────────────────────┐
│  1. Health monitor detects Neon failure (2 probes)   │
│  2. Failover manager promotes Supabase               │
│  3. Application writes to Supabase                   │
│  4. Changes captured in Supabase ha_outbox           │
│  5. Waiting for Neon recovery...                     │
└──────────────────────────────────────────────────────┘

Active DB: Supabase
State: FAILOVER
Fence Token: N+1
```

### Failback (Neon Recovered)

```
┌──────────────────────────────────────────────────────┐
│  1. Health monitor detects Neon recovery (2 probes)  │
│  2. Hold-down timer (5 seconds) ensures stability    │
│  3. Reverse sync: Supabase → Neon                    │
│  4. Consistency verification (row counts, IDs)       │
│  5. Switch active database back to Neon              │
│  6. Resume normal Neon → Supabase sync               │
└──────────────────────────────────────────────────────┘

Active DB: Neon (after verification)
State: NORMAL
Fence Token: N+2
```

---

## 5-Minute Setup

### Prerequisites

- Node.js 16+ installed
- Neon account: https://console.neon.tech
- Supabase account: https://supabase.com/dashboard

### Step 1: Clone & Install

```bash
cd rockwell_website
npm install
```

### Step 2: Configure Environment

Copy `.env.example` to `.env` and set:

```bash
# Primary database (Neon)
NEON_DATABASE_URL=postgresql://user:pass@host/db?sslmode=require
DATABASE_URL=postgresql://user:pass@host/db?sslmode=require

# Secondary database (Supabase)
SUPABASE_DATABASE_URL=postgresql://postgres:pass@host:5432/postgres?sslmode=require

# Optional: Tuning
HA_HEALTH_CHECK_INTERVAL_MS=5000
HA_FAILOVER_THRESHOLD=2
HA_SYNC_INTERVAL_MS=2000
```

### Step 3: Run Migrations

**Migrate Neon:**
```bash
npm run migrate -- --target prod
```

**Migrate Supabase:**
```bash
npm run migrate -- --target supabase
```

### Step 4: Verify HA System

```bash
npm run test:ha
```

Expected output:
```
✅ PASS: Scenario A - Normal Operation
✅ PASS: Scenario B - Failover
✅ PASS: Scenario C - Failback
✅ PASS: Scenario D - Sync Retry
✅ PASS: Scenario E - Both Down
✅ PASS: Scenario F - Split-Brain
🎉 ALL 6 HA SCENARIOS PASSED!
```

### Step 5: Start Application

```bash
npm start
```

The HA pool starts automatically and begins health monitoring.

---

## Usage Examples

### Basic Query (Automatic Routing)

```javascript
const db = require('./lib/db');

// Routes to active database (Neon by default)
const result = await db.query('SELECT * FROM inquiries LIMIT 10');
console.log(result.rows);
```

### Check HA Status

```javascript
const db = require('./lib/db');

const status = await db.getHaStatus();
console.log('Active Database:', status.activeDatabase);
console.log('State:', status.state);
console.log('Fence Token:', status.fenceToken);
console.log('Neon Healthy:', status.nodes.neon.healthy);
console.log('Supabase Healthy:', status.nodes.supabase.healthy);
console.log('Pending Sync:', status.outbox.neon.pending);
```

### Force Health Check

```javascript
const db = require('./lib/db');

const health = await db.triggerHealthCheck();
console.log('Latest health check:', health);
```

### Manual Failover (Admin Only)

```javascript
const db = require('./lib/db');

await db.triggerFailover('supabase', 'Planned maintenance window');
console.log('Failover complete. Active DB is now Supabase.');
```

### Manual Failback (Admin Only)

```javascript
const db = require('./lib/db');

await db.triggerFailback();
console.log('Failback complete. Active DB is now Neon.');
```

### Synchronize Pending Records

```javascript
const db = require('./lib/db');

const syncResult = await db.syncPending();
console.log(`Synced: ${syncResult.syncedCount}`);
console.log(`Errors: ${syncResult.errorCount}`);
console.log(`Remaining: ${syncResult.remaining}`);
```

---

## Monitoring Dashboard

### Key Metrics to Track

1. **Active Database** - Which database is currently handling writes
2. **Health Status** - Neon and Supabase health (healthy/unhealthy)
3. **Pending Outbox Count** - Records waiting to sync
4. **Fence Token** - Increments on state changes (failover/failback)
5. **Sync Lag** - Time since last successful sync
6. **Consecutive Failures** - Probe failures before failover triggers

### Admin API Endpoint (Example)

```javascript
// In your Express/server.js
app.get('/api/admin/ha-status', authenticateAdmin, async (req, res) => {
  const db = require('./lib/db');
  const status = await db.getHaStatus();
  res.json(status);
});
```

### CLI Status Check

```javascript
// scripts/check-ha-status.js
const db = require('../lib/db');

(async () => {
  const status = await db.getHaStatus();
  console.log(JSON.stringify(status, null, 2));
  await db.close();
})();
```

Run: `node scripts/check-ha-status.js`

---

## Common Operations

### Add New Table to Replication

1. Create table on both Neon and Supabase
2. Add table name to `lib/ha/schema.js` → `REPLICATED_TABLES` array
3. Add primary key mapping to `lib/ha/outbox-sync.js` → `PK_MAP`
4. Run migration:
   ```bash
   npm run migrate -- --target prod
   npm run migrate -- --target supabase
   ```
5. CDC trigger is automatically created

### Temporarily Pause HA System

```javascript
const db = require('./lib/db');
db.haPool.healthMonitor.pause();
// ... perform maintenance ...
db.haPool.healthMonitor.resume();
```

### Clear Outbox (Dev Only)

```bash
psql $NEON_DATABASE_URL -c "DELETE FROM ha_outbox WHERE status = 'synced' AND synced_at < NOW() - INTERVAL '7 days'"
```

### Check Sync Performance

```sql
-- Count pending records
SELECT COUNT(*) FROM ha_outbox WHERE status = 'pending';

-- Recent sync activity
SELECT
  source_node,
  target_node,
  table_name,
  COUNT(*) AS synced,
  MAX(synced_at) AS last_sync
FROM ha_sync_log
WHERE synced_at > NOW() - INTERVAL '1 hour'
GROUP BY source_node, target_node, table_name
ORDER BY last_sync DESC;
```

---

## Troubleshooting Quick Reference

| Symptom | Likely Cause | Quick Fix |
|---------|--------------|-----------|
| "No database pool available" | Both DBs down | Check provider status pages; verify credentials |
| Failover not triggering | Supabase also unhealthy | Check Supabase status; manual failover if needed |
| High pending outbox count | Sync errors or slow target | Check `ha_outbox` for errors; increase batch size |
| Failback failing | Schema mismatch or pending records | Run migrations on both DBs; force sync |
| Duplicate records | CDC trigger missing | Verify triggers exist; re-run migrations |
| Application stuck in FAILOVER | Failback procedure failed | Check logs; manually trigger failback |

---

## Health Check Logs

The HA system logs events to stdout:

```
[HA-Monitor] [HEALTH_CHECK] Both databases healthy
[HA-Monitor] [FAILOVER_TRIGGERED] Neon outage confirmed
[HA-Monitor] [FAILOVER_COMPLETE] Supabase promoted
[HA-Monitor] [RECOVERY_DETECTED] Neon responding
[HA-Monitor] [FAILBACK_INITIATED] Reverse sync started
[HA-Monitor] [VERIFICATION_PASSED] Consistency verified
[HA-Monitor] [FAILBACK_COMPLETE] Neon restored
```

Filter logs: `grep '\[HA-Monitor\]' server.log`

---

## Performance Tips

1. **Tune Health Check Interval**
   - Faster probes = quicker failover detection
   - Default: 5 seconds (good for most cases)
   - For critical apps: 2-3 seconds

2. **Increase Sync Batch Size**
   - For high-write workloads: `HA_SYNC_BATCH_SIZE=100`
   - Reduces sync rounds during failback

3. **Monitor Connection Pool Utilization**
   - Default max: 10 connections per pool
   - Increase if seeing connection timeouts

4. **Use Connection Pooler URLs**
   - Neon: Use pooler URL (not direct)
   - Supabase: Use transaction pooler for best compatibility

---

## Testing Failover Manually

### Simulate Neon Outage

```javascript
const db = require('./lib/db');

// Trigger failover
await db.triggerFailover('supabase', 'Manual test');

// Verify active DB
const status = await db.getHaStatus();
console.log('Active:', status.activeDatabase); // Should be 'supabase'

// Create test record (should write to Supabase)
const result = await db.query(`
  INSERT INTO inquiries (type, name, email, service_requested)
  VALUES ('test', 'Test User', 'test@example.com', 'Test Service')
  RETURNING id
`);
console.log('Created inquiry ID:', result.rows[0].id);
```

### Simulate Neon Recovery

```javascript
const db = require('./lib/db');

// Trigger failback
await db.triggerFailback();

// Verify active DB
const status = await db.getHaStatus();
console.log('Active:', status.activeDatabase); // Should be 'neon'

// Verify record synced to Neon
const result = await db.query(`
  SELECT * FROM inquiries WHERE email = 'test@example.com'
`);
console.log('Record found on Neon:', result.rows.length > 0);
```

---

## Resources

- **Full Architecture Report:** `docs/HA-ARCHITECTURE-REPORT.md`
- **Test Suite:** `scripts/test-ha.js`
- **Migration Script:** `scripts/migrate-db.js`
- **Backup Script:** `scripts/backup-db.js`
- **HA Implementation:** `lib/ha/`

---

## Support Checklist

Before reaching out for help:

- [ ] Read `docs/HA-ARCHITECTURE-REPORT.md`
- [ ] Check health status: `await db.getHaStatus()`
- [ ] Review recent HA events in logs
- [ ] Run test suite: `npm run test:ha`
- [ ] Verify both databases are accessible via direct connection
- [ ] Check outbox for pending or failed records
- [ ] Review `ha_sync_log` for recent errors

---

**Last Updated:** December 1, 2026  
**HA System Version:** 1.0  
**Status:** Production Ready ✅
