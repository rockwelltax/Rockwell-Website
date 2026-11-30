# Fix Admin Login Error - Vercel Environment Variables

## Problem
"Internal server error during authentication" - caused by missing `ADMIN_SESSION_SECRET`

## Solution - Add Missing Environment Variable

### Step 1: Go to Vercel Project Settings
1. Open https://vercel.com/dashboard
2. Select your Rockwell project
3. Click **Settings** tab
4. Click **Environment Variables** in left sidebar

### Step 2: Add ADMIN_SESSION_SECRET

Click **Add New** and enter:

**Name:**
```
ADMIN_SESSION_SECRET
```

**Value:**
```
d6df98ec649f9dc814e81571931dfd7c335e9f7a31688377f65e0b4e169ea4f366943d2962b1bff32f04ae2201dc1e3fac0a36ccc0cda5e843648efd8862cd45
```

**Environment:** Select all three:
- ✅ Production
- ✅ Preview
- ✅ Development

Click **Save**

### Step 3: Add SUPABASE_DATABASE_URL (if not yet added)

Click **Add New** and enter:

**Name:**
```
SUPABASE_DATABASE_URL
```

**Value:** Get from Supabase Dashboard
1. Go to https://supabase.com/dashboard
2. Select your project
3. Go to **Database** → **Connection Pooling**
4. Copy the **Connection string** (should start with `postgres://postgres.xxxxx`)
5. Make sure it has `?sslmode=require` at the end

**Environment:** Select all three:
- ✅ Production
- ✅ Preview
- ✅ Development

Click **Save**

### Step 4: Redeploy

After adding the variables:

1. Go to **Deployments** tab
2. Find the latest deployment
3. Click the **⋯** menu
4. Click **Redeploy**
5. Wait for deployment to complete (~1-2 minutes)

### Step 5: Test Admin Login

Once redeployed, test with these accounts:

1. **kaelmendiola26@gmail.com** / `admin123`
2. **info@rockwelldigital.com** / `@rockwell2026`
3. **info@rockwelltaxdigital.com** / `@rockwellADMIN2026`

## Verify All Required Variables Are Set

Make sure these are all in Vercel:

### Authentication & Session
- ✅ `ADMIN_SESSION_SECRET` - 128 hex characters (see value above)
- ✅ `ADMIN_ALLOWED_EMAILS` - `kaelmendiola26@gmail.com,info@rockwelldigital.com,info@rockwelltaxdigital.com`

### Database (HA System)
- ✅ `NEON_DATABASE_URL` - Pooled connection with `?sslmode=require`
- ✅ `SUPABASE_DATABASE_URL` - Pooled connection with `?sslmode=require`

### Email (Resend)
- ✅ `RESEND_API_KEY` - From https://resend.com/api-keys
- ✅ `FROM_EMAIL` - Your verified sending domain
- ✅ `ADMIN_SYSTEM_FROM_EMAIL` - For admin notifications
- ✅ `INQUIRY_NOTIFICATION_EMAIL` - Where inquiries are sent

### Cloudflare Turnstile
- ✅ `TURNSTILE_SITE_KEY` - `0x4AAAAAGgQQsEzvg9j17q9z0t`
- ✅ `TURNSTILE_SECRET_KEY` - `0x4AAAAAGgQTX48gjB_d7QBfF2vK29BkIg3QH`
- ✅ `TURNSTILE_ALLOWED_HOSTNAMES` - Your production domain(s)

### Other
- ✅ `NODE_ENV` - `production`
- ✅ `COMING_SOON_BLOCK_INQUIRIES` - `true` (if still in coming soon mode)

## After Fix

Once the redeploy completes, the admin login should work without errors. You should be able to:

1. Log in with any of the 3 admin accounts
2. Access the admin dashboard
3. Manage client inquiries, tax filings, and consult requests

## HA System Status

The High Availability system (Neon primary + Supabase secondary) will automatically:
- Route all queries to Neon (primary)
- Monitor Neon health every 30 seconds
- Automatically failover to Supabase if Neon goes down
- Sync data between databases via transactional outbox
- Automatically failback to Neon when it recovers

No manual intervention needed - it's fully automatic!

## Need Help?

If still seeing errors after redeploy:
1. Check Vercel deployment logs for specific error messages
2. Verify all environment variables are saved correctly
3. Make sure `SUPABASE_DATABASE_URL` is the **pooled** connection string (port 6543, not 5432)
4. Check that Supabase tables are created by running: `npm run migrate -- --target supabase`
