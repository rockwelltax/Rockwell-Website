# Rockwell HA Database - Visual Architecture Guide

This document provides visual diagrams to understand the High Availability database system.

---

## System Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                        ROCKWELL WEBSITE                             │
│                      (Node.js Application)                          │
│                                                                     │
│  ┌───────────────────────────────────────────────────────────────┐ │
│  │                 lib/db.js (Application Entry)                 │ │
│  │                                                               │ │
│  │  const db = require('./lib/db');                             │ │
│  │  const result = await db.query('SELECT * FROM inquiries');   │ │
│  └────────────────────────┬──────────────────────────────────────┘ │
│                           │                                         │
│  ┌────────────────────────▼──────────────────────────────────────┐ │
│  │            lib/ha/ha-pool.js (HA Coordinator)                 │ │
│  │                                                               │ │
│  │  • Query Router                                               │ │
│  │  • Health Monitoring                                          │ │
│  │  • Failover Management                                        │ │
│  │  • Background Sync Worker                                     │ │
│  └───────────┬─────────────────────────────────┬─────────────────┘ │
│              │                                 │                   │
└──────────────┼─────────────────────────────────┼───────────────────┘
               │                                 │
               │                                 │
     ┌─────────▼─────────┐           ┌──────────▼─────────┐
     │  NEON POSTGRESQL  │           │ SUPABASE POSTGRESQL│
     │   (Primary DB)    │           │  (Secondary DB)    │
     │                   │           │                    │
     │  Region: US-East  │◄─────────►│  Region: US-East   │
     │  Pooler: Active   │  2s Sync  │  Pooler: Active    │
     │                   │           │                    │
     │  ┌─────────────┐  │           │  ┌─────────────┐   │
     │  │ Application │  │           │  │ Application │   │
     │  │   Tables    │  │           │  │   Tables    │   │
     │  │             │  │           │  │             │   │
     │  │ • inquiries │  │           │  │ • inquiries │   │
     │  │ • admin_... │  │           │  │ • admin_... │   │
     │  │ • ...       │  │           │  │ • ...       │   │
     │  └─────────────┘  │           │  └─────────────┘   │
     │                   │           │                    │
     │  ┌─────────────┐  │           │  ┌─────────────┐   │
     │  │  HA Tables  │  │           │  │  HA Tables  │   │
     │  │             │  │           │  │             │   │
     │  │ • ha_outbox │  │           │  │ • ha_outbox │   │
     │  │ • ha_sync.. │  │           │  │ • ha_sync.. │   │
     │  │ • ha_clust..│  │           │  │ • ha_clust..│   │
     │  └─────────────┘  │           │  └─────────────┘   │
     │                   │           │                    │
     │  ┌─────────────┐  │           │  ┌─────────────┐   │
     │  │   Triggers  │  │           │  │   Triggers  │   │
     │  │  (Capture   │  │           │  │  (Capture   │   │
     │  │   Changes)  │  │           │  │   Changes)  │   │
     │  └─────────────┘  │           │  └─────────────┘   │
     └───────────────────┘           └────────────────────┘
```

---

## State Machine: Normal → Failover → Failback

```
        ┌─────────────────────────────────────┐
        │      INITIAL STATE: NORMAL          │
        │                                     │
        │  Active DB: Neon                    │
        │  State: NORMAL                      │
        │  Fence Token: 1                     │
        │                                     │
        │  ┌───────────────────────────────┐  │
        │  │  Application → Neon (writes)  │  │
        │  │  CDC Trigger → ha_outbox      │  │
        │  │  Background Sync → Supabase   │  │
        │  └───────────────────────────────┘  │
        └────────────────┬────────────────────┘
                         │
                         │ ❌ Neon Fails
                         │ (2 consecutive probe failures)
                         │
                         ▼
        ┌─────────────────────────────────────┐
        │     STATE: FAILOVER IN PROGRESS     │
        │                                     │
        │  1. Health monitor detects failure  │
        │  2. Check Supabase is healthy       │
        │  3. Increment fence token: 1→2      │
        │  4. Switch active DB to Supabase    │
        │  5. Update ha_cluster_state         │
        └────────────────┬────────────────────┘
                         │
                         ▼
        ┌─────────────────────────────────────┐
        │       STATE: FAILOVER ACTIVE        │
        │                                     │
        │  Active DB: Supabase                │
        │  State: FAILOVER                    │
        │  Fence Token: 2                     │
        │                                     │
        │  ┌───────────────────────────────┐  │
        │  │ Application → Supabase (write)│  │
        │  │ CDC Trigger → ha_outbox       │  │
        │  │ Changes queued for Neon sync  │  │
        │  └───────────────────────────────┘  │
        └────────────────┬────────────────────┘
                         │
                         │ ✅ Neon Recovers
                         │ (2 consecutive probe successes)
                         │ + 5s stabilization hold-down
                         │
                         ▼
        ┌─────────────────────────────────────┐
        │     STATE: FAILBACK IN PROGRESS     │
        │                                     │
        │  Supabase REMAINS ACTIVE during:    │
        │                                     │
        │  1. Reverse sync: Supabase → Neon   │
        │  2. Synchronize ALL pending records │
        │  3. Verify consistency:             │
        │     • Row counts match              │
        │     • Primary keys match            │
        │     • Zero pending outbox           │
        │  4. Only if verified ✅:            │
        │     Increment fence token: 2→3      │
        │     Switch active back to Neon      │
        └────────────────┬────────────────────┘
                         │
                         ▼
        ┌─────────────────────────────────────┐
        │      STATE: NORMAL (RESTORED)       │
        │                                     │
        │  Active DB: Neon                    │
        │  State: NORMAL                      │
        │  Fence Token: 3                     │
        │                                     │
        │  ┌───────────────────────────────┐  │
        │  │  Application → Neon (writes)  │  │
        │  │  CDC Trigger → ha_outbox      │  │
        │  │  Background Sync → Supabase   │  │
        │  └───────────────────────────────┘  │
        └─────────────────────────────────────┘
```

---

## Data Flow: Normal Operation

```
┌──────────────────────────────────────────────────────────────────┐
│                        1. User Action                            │
│                                                                  │
│  User submits contact form → POST /api/inquiries                │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│                   2. Application Layer                           │
│                                                                  │
│  api/inquiries.js receives request                              │
│  Validates form, checks rate limits, verifies CAPTCHA           │
│  Calls: await db.query('INSERT INTO inquiries ...')             │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│                   3. HA Query Router                             │
│                                                                  │
│  lib/ha/ha-pool.js receives query                               │
│  Checks activeDatabase: "neon"                                  │
│  Routes query to: neonPool                                      │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│                 4. Neon Database (Primary)                       │
│                                                                  │
│  Executes: INSERT INTO inquiries (...) VALUES (...)             │
│  Returns: { id: 123, name: "John Doe", email: "..." }          │
│                                                                  │
│  AFTER INSERT Trigger fires:                                    │
│    ha_outbox_capture_trigger()                                  │
│      ↓                                                           │
│    INSERT INTO ha_outbox (                                      │
│      event_id: uuid,                                            │
│      table_name: 'inquiries',                                   │
│      operation: 'INSERT',                                       │
│      record_id: '123',                                          │
│      payload: { id: 123, name: "John Doe", ... },              │
│      status: 'pending'                                          │
│    )                                                            │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼ (Application continues)
┌──────────────────────────────────────────────────────────────────┐
│                   5. Response to User                            │
│                                                                  │
│  api/inquiries.js sends success response                        │
│  User sees: "Thank you! Your inquiry has been submitted."       │
└──────────────────────────────────────────────────────────────────┘

                           ⏰ 2 seconds later...

┌──────────────────────────────────────────────────────────────────┐
│                 6. Background Sync Worker                        │
│                                                                  │
│  lib/ha/ha-pool.js background timer fires                       │
│  Calls: syncOutboxBatch(neonPool, supabasePool)                │
│                                                                  │
│  1. Query Neon:                                                 │
│     SELECT * FROM ha_outbox WHERE status='pending' LIMIT 50     │
│                                                                  │
│  2. For each pending record:                                    │
│     a. Connect to Supabase                                      │
│     b. SET LOCAL ha.syncing = 'on' (prevent feedback loop)      │
│     c. Execute: INSERT INTO inquiries (...) VALUES (...)        │
│                 ON CONFLICT (id) DO UPDATE SET ...              │
│     d. Record in ha_sync_log                                    │
│     e. Update Neon: UPDATE ha_outbox SET status='synced'        │
│                                                                  │
│  3. Result: syncedCount=1, errorCount=0, remaining=0           │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│              7. Supabase Database (Secondary)                    │
│                                                                  │
│  Now contains identical record:                                 │
│    id: 123, name: "John Doe", email: "..."                     │
│                                                                  │
│  Both databases are synchronized ✅                             │
└──────────────────────────────────────────────────────────────────┘
```

---

## Data Flow: Failover Scenario

```
TIME: T+0 seconds
┌──────────────────────────────────────────────────────────────────┐
│                      ⚠️ Neon Outage Begins                       │
│                                                                  │
│  Neon database becomes unreachable due to:                      │
│  • Provider maintenance                                         │
│  • Network partition                                            │
│  • Database overload                                            │
└──────────────────────────────────────────────────────────────────┘

TIME: T+5 seconds
┌──────────────────────────────────────────────────────────────────┐
│               1. Health Monitor Detects Failure                  │
│                                                                  │
│  lib/ha/health-monitor.js probes Neon:                          │
│    SELECT 1 AS probe_alive  ❌ TIMEOUT                          │
│                                                                  │
│  Neon.consecutiveFailures: 1                                    │
│  State: NORMAL (no action yet)                                  │
└──────────────────────────────────────────────────────────────────┘

TIME: T+10 seconds
┌──────────────────────────────────────────────────────────────────┐
│          2. Second Probe Fails → Failover Triggered              │
│                                                                  │
│  lib/ha/health-monitor.js probes Neon again:                    │
│    SELECT 1 AS probe_alive  ❌ TIMEOUT                          │
│                                                                  │
│  Neon.consecutiveFailures: 2 (>= threshold of 2)                │
│  Supabase.healthy: true ✅                                      │
│                                                                  │
│  Health monitor emits: 'trigger-failover'                       │
│  Logs: [FAILOVER_TRIGGERED] Neon outage confirmed               │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│                 3. Failover Manager Executes                     │
│                                                                  │
│  lib/ha/failover-manager.js receives event                      │
│                                                                  │
│  Actions:                                                       │
│  1. Verify Supabase: SELECT 1  ✅ Success                       │
│  2. fenceToken: 1 → 2                                           │
│  3. activeDatabase: "neon" → "supabase"                         │
│  4. state: "NORMAL" → "FAILOVER"                                │
│  5. UPDATE ha_cluster_state SET active='supabase',              │
│       fence_token=2, state='FAILOVER'                           │
│                                                                  │
│  Logs: [FAILOVER_COMPLETE] Supabase promoted (token: 2)        │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│          4. Application Continues on Supabase                    │
│                                                                  │
│  User submits another inquiry:                                  │
│    await db.query('INSERT INTO inquiries ...')                  │
│      ↓                                                           │
│    HA Router checks activeDatabase: "supabase"                  │
│      ↓                                                           │
│    Routes to: supabasePool ✅                                   │
│      ↓                                                           │
│    INSERT successful, returns { id: 124 }                       │
│      ↓                                                           │
│    Supabase CDC trigger captures to ha_outbox                   │
│                                                                  │
│  Result: Zero downtime, no data loss ✅                         │
└──────────────────────────────────────────────────────────────────┘
```

---

## Data Flow: Failback Scenario

```
TIME: T+0 (Neon has been down, Supabase active)
┌──────────────────────────────────────────────────────────────────┐
│                   Current State: FAILOVER                        │
│                                                                  │
│  Active DB: Supabase                                            │
│  Fence Token: 2                                                 │
│  Neon Status: Offline (5+ minutes)                              │
│                                                                  │
│  Supabase ha_outbox has 15 pending records:                     │
│    • 10 INSERTs (new inquiries)                                 │
│    • 5 UPDATEs (status changes)                                 │
└──────────────────────────────────────────────────────────────────┘

TIME: T+5 seconds
┌──────────────────────────────────────────────────────────────────┐
│                1. Health Monitor Detects Recovery                │
│                                                                  │
│  lib/ha/health-monitor.js probes Neon:                          │
│    SELECT 1 AS probe_alive  ✅ Success (25ms)                   │
│                                                                  │
│  Neon.consecutiveSuccesses: 1                                   │
│  lastRecoveryDetectedAt: NOW()                                  │
│                                                                  │
│  Logs: [RECOVERY_DETECTED] Neon responded healthy               │
│  State: FAILOVER (no action yet, waiting for stability)         │
└──────────────────────────────────────────────────────────────────┘

TIME: T+10 seconds
┌──────────────────────────────────────────────────────────────────┐
│           2. Second Probe Success + Hold-Down Timer              │
│                                                                  │
│  lib/ha/health-monitor.js probes Neon again:                    │
│    SELECT 1 AS probe_alive  ✅ Success (23ms)                   │
│                                                                  │
│  Neon.consecutiveSuccesses: 2 (>= threshold of 2)               │
│  Time since first recovery: 5 seconds (>= hold-down)            │
│                                                                  │
│  Conditions met for failback:                                   │
│    ✅ Neon stable for 2 probes                                  │
│    ✅ Hold-down period elapsed                                  │
│                                                                  │
│  Health monitor emits: 'trigger-failback'                       │
│  Logs: [FAILBACK_INITIATED] Triggering reverse sync             │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│          3. Failback Manager: Reverse Synchronization            │
│                                                                  │
│  IMPORTANT: Supabase REMAINS active during this phase!          │
│                                                                  │
│  lib/ha/failover-manager.js executes:                           │
│                                                                  │
│  Step 1: Verify Neon connectivity                               │
│    SELECT 1 FROM Neon  ✅                                       │
│                                                                  │
│  Step 2: Reverse sync loop (Supabase → Neon)                    │
│    Query Supabase:                                              │
│      SELECT * FROM ha_outbox WHERE status='pending' LIMIT 50    │
│    Found: 15 pending records                                    │
│                                                                  │
│    For each record:                                             │
│      1. Connect to Neon                                         │
│      2. SET LOCAL ha.syncing = 'on'                             │
│      3. Apply change:                                           │
│         INSERT INTO inquiries (...) VALUES (...)                │
│         ON CONFLICT (id) DO UPDATE SET ...                      │
│      4. Update Supabase outbox: status='synced'                 │
│      5. Record in ha_sync_log                                   │
│                                                                  │
│    Result: 15 records synced successfully                       │
│                                                                  │
│  Logs: [REVERSE_SYNC_COMPLETE] Synced 15 records               │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│          4. Failback Manager: Consistency Verification           │
│                                                                  │
│  lib/ha/verifier.js runs checks:                                │
│                                                                  │
│  Check 1: Pending outbox count on Supabase                      │
│    SELECT COUNT(*) FROM ha_outbox WHERE status='pending'        │
│    Result: 0 ✅                                                 │
│                                                                  │
│  Check 2: Row count comparison (all tables)                     │
│    Neon:     SELECT COUNT(*) FROM inquiries → 134               │
│    Supabase: SELECT COUNT(*) FROM inquiries → 134               │
│    Match: ✅                                                    │
│                                                                  │
│  Check 3: Primary key high-water marks                          │
│    Neon:     SELECT MAX(id) FROM inquiries → 124                │
│    Supabase: SELECT MAX(id) FROM inquiries → 124                │
│    Match: ✅                                                    │
│                                                                  │
│  Verification Result: success=true ✅                           │
│                                                                  │
│  Logs: [VERIFICATION_PASSED] 100% consistent                    │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│            5. Failback Manager: Switch Back to Neon              │
│                                                                  │
│  ONLY AFTER verification passes:                                │
│                                                                  │
│  Actions:                                                       │
│  1. fenceToken: 2 → 3                                           │
│  2. activeDatabase: "supabase" → "neon"                         │
│  3. state: "FAILOVER" → "NORMAL"                                │
│  4. lastRecoveryDetectedAt: null                                │
│  5. UPDATE ha_cluster_state on BOTH databases:                  │
│       active='neon', fence_token=3, state='NORMAL'              │
│                                                                  │
│  Logs: [FAILBACK_COMPLETE] Neon restored (token: 3)            │
└──────────────────────────┬───────────────────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────────────────┐
│               6. Application Back to Normal Operation            │
│                                                                  │
│  New queries route to Neon:                                     │
│    await db.query('INSERT INTO inquiries ...')                  │
│      ↓                                                           │
│    HA Router checks activeDatabase: "neon"                      │
│      ↓                                                           │
│    Routes to: neonPool ✅                                       │
│                                                                  │
│  Background sync resumes: Neon → Supabase                       │
│                                                                  │
│  Result: Normal operation restored ✅                           │
│          All downtime data preserved ✅                         │
│          Zero duplicate records ✅                              │
└──────────────────────────────────────────────────────────────────┘
```

---

## Monitoring Dashboard Layout

```
┌───────────────────────────────────────────────────────────────────┐
│              ROCKWELL HA DATABASE STATUS DASHBOARD               │
├───────────────────────────────────────────────────────────────────┤
│                                                                   │
│  ┌─────────────────────────────────────────────────────────────┐ │
│  │               PRIMARY SYSTEM STATUS                         │ │
│  │                                                             │ │
│  │  Active Database:  [NEON]                                  │ │
│  │  Current State:    NORMAL                                  │ │
│  │  Fence Token:      3                                       │ │
│  │  Last Updated:     2026-12-01 10:00:00 UTC                 │ │
│  └─────────────────────────────────────────────────────────────┘ │
│                                                                   │
│  ┌────────────────────────────┐  ┌────────────────────────────┐  │
│  │      NEON (Primary)        │  │   SUPABASE (Secondary)     │  │
│  │                            │  │                            │  │
│  │  Status: 🟢 HEALTHY        │  │  Status: 🟢 HEALTHY        │  │
│  │  Latency: 23ms             │  │  Latency: 45ms             │  │
│  │  Last Probe: 10:00:00      │  │  Last Probe: 10:00:00      │  │
│  │  Consecutive Success: 120  │  │  Consecutive Success: 120  │  │
│  │  Consecutive Failures: 0   │  │  Consecutive Failures: 0   │  │
│  │  Last Error: None          │  │  Last Error: None          │  │
│  └────────────────────────────┘  └────────────────────────────┘  │
│                                                                   │
│  ┌─────────────────────────────────────────────────────────────┐ │
│  │                 SYNCHRONIZATION STATUS                      │ │
│  │                                                             │ │
│  │  Neon Outbox:                                               │ │
│  │    Pending: 0        Synced: 1,234      Failed: 0          │ │
│  │    Last Sync: 2026-12-01 09:59:58 UTC                       │ │
│  │                                                             │ │
│  │  Supabase Outbox:                                           │ │
│  │    Pending: 0        Synced: 0          Failed: 0          │ │
│  │    Last Sync: Never (secondary only syncs during failover)  │ │
│  │                                                             │ │
│  │  Sync Performance:                                          │ │
│  │    Avg Lag: 2.3s     Throughput: 50 rec/batch              │ │
│  └─────────────────────────────────────────────────────────────┘ │
│                                                                   │
│  ┌─────────────────────────────────────────────────────────────┐ │
│  │                   RECENT HA EVENTS                          │ │
│  │                                                             │ │
│  │  10:00:00  [INFO]    Health check completed                │ │
│  │  09:30:15  [SUCCESS] Failback complete (token: 3)          │ │
│  │  09:30:10  [SUCCESS] Verification passed                   │ │
│  │  09:30:05  [INFO]    Reverse sync complete (15 records)    │ │
│  │  09:30:00  [INFO]    Failback initiated                    │ │
│  │  09:29:55  [INFO]    Neon recovery detected                │ │
│  │  09:00:10  [SUCCESS] Failover complete (token: 2)          │ │
│  │  09:00:05  [WARNING] Neon outage confirmed                 │ │
│  └─────────────────────────────────────────────────────────────┘ │
│                                                                   │
│  ┌─────────────────────────────────────────────────────────────┐ │
│  │                   MANUAL ACTIONS                            │ │
│  │                                                             │ │
│  │  [Trigger Health Check]  [Force Sync]  [View Logs]         │ │
│  │  [Manual Failover]       [Manual Failback]                 │ │
│  └─────────────────────────────────────────────────────────────┘ │
└───────────────────────────────────────────────────────────────────┘
```

---

## Decision Tree: Query Routing

```
                    User Makes Database Query
                              │
                              ▼
                  ┌───────────────────────┐
                  │  lib/ha/ha-pool.js    │
                  │  query(sql, params)   │
                  └───────────┬───────────┘
                              │
                              ▼
                  ┌───────────────────────┐
                  │ Check activeDatabase  │
                  └───────────┬───────────┘
                              │
                ┌─────────────┴─────────────┐
                │                           │
                ▼                           ▼
      ┌──────────────────┐        ┌──────────────────┐
      │  activeDatabase  │        │  activeDatabase  │
      │   == "neon"      │        │  == "supabase"   │
      └────────┬─────────┘        └────────┬─────────┘
               │                           │
               ▼                           ▼
      ┌──────────────────┐        ┌──────────────────┐
      │  Is neonPool     │        │ Is supabasePool  │
      │  configured?     │        │  configured?     │
      └────────┬─────────┘        └────────┬─────────┘
               │                           │
         ┌─────┴─────┐             ┌───────┴────────┐
         │           │             │                │
         ▼           ▼             ▼                ▼
       Yes          No           Yes               No
         │           │             │                │
         ▼           │             ▼                │
  ┌────────────┐    │      ┌────────────┐          │
  │  Execute   │    │      │  Execute   │          │
  │  on Neon   │    │      │on Supabase │          │
  └──────┬─────┘    │      └──────┬─────┘          │
         │          │             │                │
         ▼          │             ▼                │
  ┌────────────┐    │      ┌────────────┐          │
  │  Success?  │    │      │  Success?  │          │
  └──────┬─────┘    │      └──────┬─────┘          │
         │          │             │                │
   ┌─────┴─────┐    │       ┌─────┴─────┐          │
   │           │    │       │           │          │
   ▼           ▼    ▼       ▼           ▼          ▼
  Yes    Connection Error  Yes    Connection Error │
   │           │            │           │          │
   ▼           ▼            ▼           ▼          ▼
┌──────┐ ┌──────────┐  ┌──────┐ ┌──────────┐ ┌──────────┐
│Return│ │  Trigger │  │Return│ │  Trigger │ │  Throw   │
│Result│ │  Health  │  │Result│ │  Health  │ │  Error:  │
│  ✅  │ │  Check + │  │  ✅  │ │  Check + │ │No DB Pool│
│      │ │  Retry   │  │      │ │  Retry   │ │Available │
└──────┘ └────┬─────┘  └──────┘ └────┬─────┘ └──────────┘
              │                      │
              ▼                      ▼
        (May failover          (May failback
         to Supabase)           to Neon)
```

---

**END OF VISUAL GUIDE**

These diagrams provide a complete visual understanding of the Rockwell HA database architecture, covering normal operation, failover scenarios, failback procedures, and monitoring dashboards.
