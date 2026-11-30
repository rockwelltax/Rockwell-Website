# Rockwell HA Database - Production Deployment Guide

## Pre-Deployment Checklist

Before deploying the High Availability database architecture to production, ensure all items below are completed.

---

## Phase 1: Infrastructure Setup

### 1.1 Provision Neon Database (Primary)

- [ ] Create Neon project: https://console.neon.tech
- [ ] Select region closest to your application servers
- [ ] Note the project ID and database name
- [ ] Create least-privilege role `rockwell_app_user`:
  ```sql
  CREATE ROLE rockwell_app_user WITH LOGIN PASSWORD 'secure_password_here';
  GRANT CONNECT ON DATABASE neondb TO rockwell_app_user;
  GRANT USAGE ON SCHEMA public TO rockwell_app_user;
  ```
- [ ] Copy the **pooled connection string** (not direct):
  ```
  postgresql://rockwell_app_user:password@ep-xxx-pooler.region.aws.neon.tech/neondb?sslmode=require
  ```
- [ ] Store as `NEON_DATABASE_URL` in your secrets manager

### 1.2 Provision Supabase Database (Secondary)

- [ ] Create Supabase project: https://supabase.com/dashboard
- [ ] Select same region as Neon (or closest available)
- [ ] Navigate to: **Project Settings → Database**
- [ ] Copy the **Connection Pooling** string (transaction mode):
  ```
  postgresql://postgres.xxx:password@aws-0-region.pooler.supabase.com:5432/postgres
  ```
- [ ] Store as `SUPABASE_DATABASE_URL` in your secrets manager

### 1.3 Network Security

- [ ] Configure Neon IP Allow List (if using):
  - Add your application server IPs
  - Add CI/CD runner IPs
  - Add developer IPs (optional for dev/staging)

- [ ] Configure Supabase Network Restrictions (if available):
  - Add your application server IPs

- [ ] Test connectivity from application server:
  ```bash
  psql "$NEON_DATABASE_URL" -c "SELECT 1"
  psql "$SUPABASE_DATABASE_URL" -c "SELECT 1"
  ```

---

## Phase 2: Schema Migration

### 2.1 Set Migration Connection Strings

For migrations, use **schema owner** credentials (not the app role).

```bash
# .env or deployment environment
MIGRATION_DATABASE_URL=postgresql://neondb_owner:password@ep-xxx.region.aws.neon.tech/neondb
```

### 2.2 Run Migrations on Neon (Primary)

```bash
# Production
npm run migrate -- --target prod

# Or manually with schema owner credentials
psql "$MIGRATION_DATABASE_URL" < migrations/001-initial-schema.sql
psql "$MIGRATION_DATABASE_URL" < migrations/002-ha-infrastructure.sql
```

**Expected output:**
```
✅ Schema tables, additive columns, and indexes applied.
✅ High Availability tables (ha_outbox, ha_sync_log, ha_cluster_state) and CDC triggers applied.
✅ Least-privilege grants verified for rockwell_app_user.
🎉 Migration completed successfully for PROD!
```

### 2.3 Run Migrations on Supabase (Secondary)

```bash
npm run migrate -- --target supabase
```

**Expected output:**
```
✅ Schema tables, additive columns, and indexes applied.
✅ High Availability tables (ha_outbox, ha_sync_log, ha_cluster_state) and CDC triggers applied.
✅ Least-privilege grants verified for rockwell_app_user.
🎉 Migration completed successfully for SUPABASE!
```

### 2.4 Verify Schema Consistency

Run the consistency check:

```bash
npm run test:ha
```

Expected output includes:
```
✅ PASS: Scenario A - Normal Operation
✅ PASS: Scenario C - Neon Recovers & Automatic Verified Failback
🎉 ALL 6 HIGH AVAILABILITY ARCHITECTURE SCENARIOS PASSED!
```

If verification fails, review error messages and ensure both databases have identical schemas.

---

## Phase 3: Application Configuration

### 3.1 Set Production Environment Variables

Add to your deployment environment (Vercel, Railway, Render, etc.):

```bash
# Required
NODE_ENV=production
NEON_DATABASE_URL=postgresql://rockwell_app_user:xxx@ep-xxx-pooler.region.aws.neon.tech/neondb?sslmode=require
DATABASE_URL=postgresql://rockwell_app_user:xxx@ep-xxx-pooler.region.aws.neon.tech/neondb?sslmode=require
SUPABASE_DATABASE_URL=postgresql://postgres.xxx:yyy@aws-0-region.pooler.supabase.com:5432/postgres?sslmode=require

# Optional tuning (use defaults if unsure)
HA_HEALTH_CHECK_INTERVAL_MS=5000
HA_HEALTH_CHECK_TIMEOUT_MS=2500
HA_FAILOVER_THRESHOLD=2
HA_RECOVERY_THRESHOLD=2
HA_FAILBACK_HOLD_DOWN_MS=5000
HA_SYNC_INTERVAL_MS=2000
HA_SYNC_BATCH_SIZE=50
HA_SYNC_MAX_RETRIES=5
```

### 3.2 Verify Environment Variable Loading

Create a test script:

```javascript
// scripts/verify-env.js
const { haConfig } = require('./lib/ha/config');

console.log('HA Configuration:');
console.log('  NODE_ENV:', haConfig.isProduction ? 'production' : 'development');
console.log('  Neon URL:', haConfig.neonUrl ? 'Configured ✅' : 'MISSING ❌');
console.log('  Supabase URL:', haConfig.supabaseUrl ? 'Configured ✅' : 'MISSING ❌');
console.log('  Health Check Interval:', haConfig.healthCheckIntervalMs + 'ms');
console.log('  Failover Threshold:', haConfig.consecutiveFailuresThreshold);
console.log('  Sync Interval:', haConfig.syncIntervalMs + 'ms');
```

Run: `node scripts/verify-env.js`

### 3.3 Seed Initial Data

```bash
# Seed admin user (only if missing)
npm run init-db
```

---

## Phase 4: Deploy Application

### 4.1 Vercel Deployment

```bash
# Install Vercel CLI
npm i -g vercel

# Login
vercel login

# Deploy to production
vercel --prod

# Verify environment variables in Vercel dashboard
# Settings → Environment Variables
```

### 4.2 Railway Deployment

```bash
# Install Railway CLI
npm i -g @railway/cli

# Login
railway login

# Link to project
railway link

# Deploy
railway up

# Set environment variables
railway variables set NEON_DATABASE_URL="..."
railway variables set SUPABASE_DATABASE_URL="..."
```

### 4.3 Docker Deployment

```dockerfile
# Dockerfile
FROM node:18-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production
COPY . .
EXPOSE 3000
CMD ["node", "server.js"]
```

Build and run:
```bash
docker build -t rockwell-website .
docker run -p 3000:3000 \
  -e NEON_DATABASE_URL="..." \
  -e SUPABASE_DATABASE_URL="..." \
  rockwell-website
```

---

## Phase 5: Post-Deployment Verification

### 5.1 Application Health Check

```bash
curl https://your-domain.com/api/site-status
```

Expected response:
```json
{
  "success": true,
  "status": "coming_soon",
  "is_published": false,
  "server_time": "2026-12-01T10:00:00.000Z"
}
```

### 5.2 HA System Status Check

**Admin only** (requires authenticated session):

```bash
curl https://your-domain.com/api/site-status?action=ha-status \
  -H "Cookie: rockwell_admin_session=xxx" \
  -H "Authorization: Bearer xxx"
```

Expected response:
```json
{
  "success": true,
  "ha": {
    "activeDatabase": "neon",
    "state": "NORMAL",
    "fenceToken": 1,
    "nodes": {
      "neon": {
        "healthy": true,
        "latencyMs": 23,
        "consecutiveSuccesses": 10
      },
      "supabase": {
        "healthy": true,
        "latencyMs": 45,
        "consecutiveSuccesses": 10
      }
    },
    "outbox": {
      "neon": { "pending": 0, "synced": 0 },
      "supabase": { "pending": 0, "synced": 0 }
    }
  }
}
```

### 5.3 Test Inquiry Submission

Submit a test inquiry through the contact form:

1. Navigate to: `https://your-domain.com/contact`
2. Fill form and submit
3. Check admin portal: `https://your-domain.com/admin`
4. Verify inquiry appears in dashboard

### 5.4 Verify Database Synchronization

Check Neon:
```sql
SELECT COUNT(*) FROM ha_outbox WHERE status = 'pending';
-- Should be 0 or low number

SELECT COUNT(*) FROM ha_outbox WHERE status = 'synced';
-- Should match number of operations since deployment
```

Check Supabase:
```sql
SELECT COUNT(*) FROM inquiries;
-- Should match count in Neon
```

---

## Phase 6: Monitoring Setup

### 6.1 Log Monitoring

**Using Vercel:**
- Navigate to: **Deployments → [Latest] → Logs**
- Filter for: `[HA-Monitor]`
- Set up log drain to external service (Datadog, Logtail, etc.)

**Using Railway:**
- Railway dashboard → Logs
- Filter for: `[HA-Monitor]`

**Using Docker/Server:**
```bash
# Real-time logs
docker logs -f rockwell-website | grep '\[HA-Monitor\]'

# Or on server
tail -f /var/log/rockwell/app.log | grep '\[HA-Monitor\]'
```

### 6.2 Health Check Endpoint

Create a monitoring endpoint:

```javascript
// In server.js or separate monitoring route
app.get('/health', async (req, res) => {
  try {
    const db = require('./lib/db');
    const haStatus = await db.getHaStatus();
    
    const isHealthy = 
      haStatus.nodes.neon.healthy || 
      haStatus.nodes.supabase.healthy;

    res.status(isHealthy ? 200 : 503).json({
      status: isHealthy ? 'healthy' : 'degraded',
      activeDatabase: haStatus.activeDatabase,
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    res.status(503).json({
      status: 'error',
      error: err.message
    });
  }
});
```

**Configure uptime monitoring:**
- UptimeRobot: https://uptimerobot.com
- Pingdom: https://www.pingdom.com
- StatusCake: https://www.statuscake.com

Set to check: `https://your-domain.com/health` every 1-5 minutes

### 6.3 Alert Configuration

Set up alerts for critical events:

| Alert Condition | Severity | Action |
|----------------|----------|--------|
| `/health` returns 503 | Critical | Page on-call engineer |
| `CLUSTER_DEGRADED` in logs | Critical | Page on-call engineer |
| `FAILOVER_TRIGGERED` in logs | High | Notify team Slack channel |
| `FAILBACK_ERROR` in logs | High | Notify team Slack channel |
| `ha_outbox.pending > 1000` | Medium | Investigate sync lag |
| Neon or Supabase latency > 500ms | Low | Monitor performance |

**Example Datadog alert:**
```yaml
name: "Rockwell HA Cluster Degraded"
query: "logs('CLUSTER_DEGRADED').count() > 0"
message: |
  🚨 CRITICAL: Rockwell HA database cluster is degraded!
  Both Neon and Supabase are unavailable.
  @pagerduty-rockwell-oncall
```

### 6.4 Database Metrics

Monitor these database metrics:

**Neon Console:**
- Active connections
- Query latency (p50, p95, p99)
- Compute autoscaling activity
- Storage usage

**Supabase Dashboard:**
- Database size
- API requests (if using Supabase APIs)
- Connection pool utilization

---

## Phase 7: Backup Strategy

### 7.1 Automated Daily Backups

Create a daily backup cron job:

```bash
# crontab -e
0 2 * * * cd /path/to/rockwell_website && npm run backup -- --source prod >> /var/log/rockwell/backup.log 2>&1
```

Or use a CI/CD scheduled job (GitHub Actions, GitLab CI):

```yaml
# .github/workflows/backup.yml
name: Daily Database Backup
on:
  schedule:
    - cron: '0 2 * * *'  # 2 AM UTC daily
  workflow_dispatch:

jobs:
  backup:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - uses: actions/setup-node@v3
        with:
          node-version: '18'
      - run: npm ci
      - name: Create backup
        env:
          MIGRATION_DATABASE_URL: ${{ secrets.MIGRATION_DATABASE_URL }}
        run: npm run backup -- --source prod
      - name: Upload backup artifact
        uses: actions/upload-artifact@v3
        with:
          name: db-backup-${{ github.run_number }}
          path: backups/*.json
          retention-days: 30
```

### 7.2 Off-Site Backup Storage

Upload backups to S3 or equivalent:

```javascript
// scripts/backup-and-upload.js
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const AWS = require('@aws-sdk/client-s3');

async function backupAndUpload() {
  // Create backup
  const backupFile = execSync('npm run backup -- --source prod', { encoding: 'utf8' });
  const match = backupFile.match(/backup-prod-(.+)\.json/);
  if (!match) throw new Error('Backup file not found');
  
  const filename = `backup-prod-${match[1]}.json`;
  const filepath = path.join(__dirname, '..', 'backups', filename);
  
  // Upload to S3
  const s3 = new AWS.S3Client({ region: 'us-east-1' });
  await s3.send(new AWS.PutObjectCommand({
    Bucket: 'rockwell-db-backups',
    Key: `production/${filename}`,
    Body: fs.readFileSync(filepath),
    ServerSideEncryption: 'AES256'
  }));
  
  console.log(`✅ Backup uploaded: s3://rockwell-db-backups/production/${filename}`);
}

backupAndUpload().catch(console.error);
```

### 7.3 Backup Retention Policy

- **Daily backups:** Keep for 30 days
- **Weekly backups:** Keep for 90 days
- **Monthly backups:** Keep for 1 year
- **Pre-deployment snapshots:** Keep indefinitely

---

## Phase 8: Disaster Recovery Testing

### 8.1 Scheduled Failover Drill

**Quarterly test** (off-peak hours):

1. **Announce maintenance window** to team
2. **Trigger manual failover:**
   ```javascript
   const db = require('./lib/db');
   await db.triggerFailover('supabase', 'Quarterly DR drill');
   ```
3. **Verify application continues to work** on Supabase
4. **Submit test inquiries**
5. **Wait 5 minutes** (simulate extended outage)
6. **Trigger manual failback:**
   ```javascript
   await db.triggerFailback();
   ```
7. **Verify all test inquiries synced** to Neon
8. **Document results** and update runbooks

### 8.2 Backup Restoration Test

**Bi-annually** (staging environment only):

1. **Create fresh backup:**
   ```bash
   npm run backup -- --source prod
   ```
2. **Restore to isolated schema:**
   ```bash
   npm run backup -- --verify-restore backups/backup-prod-xxx.json --target dev
   ```
3. **Verify data integrity** (SHA-256 checksums match)
4. **Document restoration time** and any issues

---

## Phase 9: Performance Optimization

### 9.1 Connection Pool Tuning

If seeing connection exhaustion errors:

```bash
# Increase max connections per pool
HA_POOL_MAX=20  # Default: 10
```

Monitor with:
```sql
SELECT count(*) FROM pg_stat_activity WHERE datname = 'neondb';
```

### 9.2 Health Check Tuning

For mission-critical apps requiring faster failover:

```bash
HA_HEALTH_CHECK_INTERVAL_MS=2000  # Check every 2s (default: 5s)
HA_HEALTH_CHECK_TIMEOUT_MS=1000   # 1s timeout (default: 2.5s)
HA_FAILOVER_THRESHOLD=1           # Failover after 1 failure (default: 2)
```

**Tradeoff:** More aggressive = faster failover but higher false positive rate

### 9.3 Sync Performance Optimization

For high-write workloads:

```bash
HA_SYNC_INTERVAL_MS=1000     # Sync every 1s (default: 2s)
HA_SYNC_BATCH_SIZE=100       # Larger batches (default: 50)
```

Monitor pending outbox count:
```sql
SELECT COUNT(*) FROM ha_outbox WHERE status = 'pending';
```

If consistently > 100, increase batch size or decrease interval.

---

## Phase 10: Security Hardening

### 10.1 Credential Rotation

**Quarterly rotation** of database passwords:

1. **Generate new passwords:**
   ```bash
   openssl rand -base64 32
   ```
2. **Update in Neon Console** (or via API)
3. **Update in Supabase Dashboard**
4. **Update environment variables** in deployment platform
5. **Redeploy application**
6. **Verify connectivity** via health check

### 10.2 SSL/TLS Verification

Ensure all connection strings use `sslmode=require` or `sslmode=verify-full`:

```bash
# Good
postgresql://user:pass@host/db?sslmode=require

# Better (if using certificate pinning)
postgresql://user:pass@host/db?sslmode=verify-full&sslrootcert=/path/to/ca.crt
```

### 10.3 Least-Privilege Review

**Annually**, audit database role permissions:

```sql
-- Check rockwell_app_user grants
SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE grantee = 'rockwell_app_user'
ORDER BY table_name, privilege_type;

-- Verify zero DDL privileges
SELECT has_table_privilege('rockwell_app_user', 'inquiries', 'TRUNCATE');
-- Should return: false
```

---

## Rollback Plan

### If Deployment Fails

1. **Identify failure point** (migration, app start, health check)
2. **If migration failed:**
   - Rollback migrations manually
   - Restore from pre-deployment backup if data corrupted
3. **If app fails to start:**
   - Check environment variables
   - Verify connection strings
   - Review startup logs
4. **If HA system not working:**
   - Temporarily disable HA by commenting out `lib/db.js` HA initialization
   - Use direct Neon connection as fallback
   - Debug HA configuration offline

### Emergency Fallback to Single Database

If HA system causes issues in production:

```javascript
// lib/db.js - EMERGENCY FALLBACK
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.NEON_DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10
});

module.exports = {
  query: (text, params) => pool.query(text, params),
  getClient: () => pool.connect(),
  pool,
  close: () => pool.end()
};
```

Redeploy with this simplified version, then investigate HA issues offline.

---

## Post-Deployment Checklist

After 24 hours of production operation:

- [ ] No `CLUSTER_DEGRADED` events in logs
- [ ] Health check endpoint returns 200
- [ ] Active database is Neon (normal state)
- [ ] Pending outbox count < 10
- [ ] All inquiries successfully submitted
- [ ] Admin portal loads successfully
- [ ] HA status shows both databases healthy
- [ ] No connection pool exhaustion errors
- [ ] Application latency within acceptable range (<100ms p95)
- [ ] First backup completed successfully

---

## Support Contacts

### Database Providers

- **Neon Support:** https://neon.tech/docs/introduction/support
- **Supabase Support:** https://supabase.com/docs/guides/platform/going-into-prod#support

### Internal Team

- **On-call Engineer:** [PagerDuty / Phone Number]
- **DevOps Lead:** [Email / Slack]
- **CTO:** [Email / Phone]

### Escalation Path

1. **Alert triggered** → On-call engineer notified
2. **Engineer investigates** using runbooks (Section 12 in HA Architecture Report)
3. **If unresolved in 30 minutes** → Escalate to DevOps Lead
4. **If critical outage > 1 hour** → Escalate to CTO

---

## Success Criteria

Deployment is considered successful when:

✅ **Application healthy** - Health check returns 200  
✅ **HA system operational** - Both databases healthy, sync lag < 5s  
✅ **Zero data loss** - All test inquiries synced correctly  
✅ **Monitoring active** - Alerts configured and tested  
✅ **Backups scheduled** - First backup completed  
✅ **Documentation updated** - Runbooks reflect production config  
✅ **Team trained** - On-call engineers familiar with HA procedures  

---

## Next Steps After Deployment

1. **Week 1:** Monitor closely, review logs daily
2. **Week 2:** Run first failover drill
3. **Month 1:** Review performance metrics, tune if needed
4. **Quarter 1:** Perform DR drill and backup restoration test
5. **Year 1:** Conduct security audit and credential rotation

---

**Document Version:** 1.0  
**Last Updated:** December 1, 2026  
**Deployment Status:** Ready for Production ✅
