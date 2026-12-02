const bcrypt = require('bcryptjs');
const db = require('../lib/db');
const { INQUIRY_NOTIFICATION_EMAIL, sendClientConfirmation, sendAdminNotification } = require('../lib/email');
const {
  getClientIp,
  computeSupplementaryFingerprint,
  getOrIssueDeviceCookie,
  createSignedFormToken,
  verifySignedFormToken,
  verifyAdminSession,
  deriveAdvisoryLockPair,
  sortAdvisoryLockPairs
} = require('../lib/auth-token');
const { hasLiveTurnstileConfig, getTurnstileSiteKey, verifyTurnstileToken } = require('../lib/turnstile');
const { createCaptchaChallenge, verifyCaptchaChallenge } = require('../lib/captcha');
const {
  detectSensitiveSsnData,
  evaluateInquirySubmission,
  getExpectedTurnstileAction
} = require('../lib/spam-filter');
const { logSecurityEvent } = require('../lib/audit');

const ALLOWED_STATUS_UPDATES = new Set([
  'new',
  'reviewed',
  'contacted',
  'completed',
  'spam_archived'
]);

const FORM_COOLDOWN_MINUTES = 30;
const FORM_COOLDOWN_SECONDS = FORM_COOLDOWN_MINUTES * 60;

const FORM_SCOPE_LABELS = {
  w2_tax: 'Individual Tax Return (W-2)',
  '1099_tax': 'Self-Employed / 1099 Tax Return',
  firm_support: 'Tax Firm Support',
  contact_tax_inquiry: 'Contact Form (Tax Preparation Inquiry)',
  bookkeeping: 'Contact Form (Bookkeeping)',
  digital_services: 'Contact Form (Digital Services)',
  general_contact: 'Contact Form (General Inquiry)'
};

function resolveCooldownFormScope(clean) {
  const details = clean?.details || {};
  const isTaxQuestionnaire =
    (clean.type === 'w2_tax' || clean.type === '1099_tax') &&
    (details.taxYear !== undefined || details.states !== undefined || details.filingStatus !== undefined);

  if (isTaxQuestionnaire) return clean.type;
  if (clean.type === 'firm_support') return 'firm_support';
  if (clean.type === 'w2_tax') return 'contact_tax_inquiry';
  return clean.type;
}

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    if (req.body.length > 32768) return null;
    try { return JSON.parse(req.body); } catch (_) {}
  }
  return {};
}

function applyCorsHeaders(req, res) {
  const origin = req.headers?.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');
}

module.exports = async function handler(req, res) {
  applyCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const action = String(req.query?.action || '').toLowerCase();

  // ── 0. PUBLIC FORM CONFIG & SIGNED DEVICE COOKIE INIT (GET ?action=config) ──
  if (req.method === 'GET' && action === 'config') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      getOrIssueDeviceCookie(req, res);
      const formToken = createSignedFormToken();
      const liveTurnstile = hasLiveTurnstileConfig();
      const siteKey = liveTurnstile ? getTurnstileSiteKey() : null;
      const formAction = String(req.query?.formAction || 'general').trim();
      const captchaPayload = liveTurnstile
        ? null
        : createCaptchaChallenge({ action: formAction });
      if (captchaPayload) {
        delete captchaPayload._testAnswer;
      }

      return res.status(200).json({
        success: true,
        securityMode: liveTurnstile ? 'turnstile' : 'captcha',
        turnstileSiteKey: siteKey,
        captcha: captchaPayload,
        formToken,
        followUpEmail: INQUIRY_NOTIFICATION_EMAIL
      });
    } catch (err) {
      console.error('Form config init error:', err.message);
      return res.status(500).json({ error: 'Unable to initialize form security configuration.' });
    }
  }

  // ── 0b. REFRESH BUILT-IN CAPTCHA CHALLENGE (GET ?action=captcha) ──
  if (req.method === 'GET' && action === 'captcha') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      getOrIssueDeviceCookie(req, res);
      const formAction = String(req.query?.formAction || 'general').trim();
      const captchaPayload = createCaptchaChallenge({ action: formAction });
      delete captchaPayload._testAnswer;
      return res.status(200).json({
        success: true,
        captcha: captchaPayload
      });
    } catch (err) {
      console.error('CAPTCHA refresh error:', err.message);
      return res.status(500).json({ error: 'Unable to generate a new security code.' });
    }
  }

  // ── 1. GET /api/inquiries (List Inquiries - Admin Only) ───────
  if (req.method === 'GET') {
    const auth = await verifyAdminSession(req, { requireCsrf: false });
    if (!auth.ok) {
      return res.status(auth.statusCode).json({ error: auth.error });
    }

    try {
      const { type, status, search, includeArchived } = req.query || {};
      let query = 'SELECT * FROM inquiries WHERE 1=1';
      const params = [];

      if (type && type !== 'all') {
        params.push(type);
        query += ` AND type = $${params.length}`;
      }

      if (status && status !== 'all') {
        params.push(status);
        query += ` AND status = $${params.length}`;
      } else if (includeArchived !== 'true') {
        query += ` AND status != 'spam_archived'`;
      }

      if (search) {
        params.push(`%${String(search).slice(0, 100)}%`);
        query += ` AND (name ILIKE $${params.length} OR email ILIKE $${params.length} OR phone ILIKE $${params.length})`;
      }

      query += ' ORDER BY created_at DESC LIMIT 200';

      const result = await db.query(query, params);
      return res.status(200).json({ inquiries: result.rows });
    } catch (err) {
      console.error('Error fetching inquiries:', err.message);
      return res.status(500).json({ error: 'Failed to retrieve inquiries' });
    }
  }

  // ── 2. POST /api/inquiries (Submit New Verified Inquiry) ──────
  if (req.method === 'POST') {
    const body = parseBody(req);
    if (!body || typeof body !== 'object') {
      return res.status(413).json({ error: 'Invalid or oversized request payload.' });
    }

    if (JSON.stringify(body).length > 32768) {
      return res.status(413).json({ error: 'Request payload exceeds 32KB limit.' });
    }

    const ip = getClientIp(req);
    let deviceInfo;
    try {
      deviceInfo = getOrIssueDeviceCookie(req, res);
    } catch (err) {
      console.error('Device cookie error:', err.message);
      return res.status(503).json({ error: 'Security configuration error.' });
    }

    const fpHash = computeSupplementaryFingerprint(req);

    // Step A: Server-Side Coming Soon Protection (Admin Preview requires verified server session)
    try {
      const pubRes = await db.query(`
        SELECT
          NOW() AT TIME ZONE 'UTC' AS db_time,
          (SELECT value FROM site_settings WHERE key = 'publishing') AS value
      `);
      const dbNow = new Date(pubRes.rows[0]?.db_time || Date.now()).getTime();
      const pubSetting = pubRes.rows[0]?.value || { status: 'coming_soon' };
      const isSiteLive =
        pubSetting.status === 'published' ||
        (pubSetting.status === 'scheduled' &&
         pubSetting.scheduled_at &&
         new Date(pubSetting.scheduled_at).getTime() <= dbNow);

      if (!isSiteLive && process.env.COMING_SOON_BLOCK_INQUIRIES === 'true') {
        const adminCheck = await verifyAdminSession(req, { requireCsrf: false });
        if (!adminCheck.ok) {
          await logSecurityEvent({
            eventType: 'inquiry_blocked_coming_soon',
            severity: 'warn',
            ipAddress: ip,
            deviceHash: deviceInfo.deviceHash,
            metadata: { siteStatus: pubSetting.status }
          });
          return res.status(403).json({
            error: 'The website is currently in Coming Soon mode and is not accepting public form submissions yet.'
          });
        }
      }
    } catch (err) {
      console.error('Coming soon verification error:', err.message);
      return res.status(503).json({ error: 'Unable to verify site availability.' });
    }

    // Step B: Honeypot Verification
    const hp1 = String(body._hp || body.details?._hp || '').trim();
    const hp2 = String(body.website_url || body.details?.website_url || '').trim();
    if (hp1 || hp2) {
      await logSecurityEvent({
        eventType: 'inquiry_rejected_honeypot',
        severity: 'warn',
        ipAddress: ip,
        deviceHash: deviceInfo.deviceHash,
        metadata: { reason: 'honeypot_filled' }
      });
      return res.status(400).json({ error: 'Unable to process submission.' });
    }

    // Step C: Signed Form Interaction Timing Verification (>= 2.5s)
    const timerCheck = verifySignedFormToken(body._ft);
    if (!timerCheck.valid) {
      await logSecurityEvent({
        eventType: 'inquiry_rejected_timing',
        severity: 'warn',
        ipAddress: ip,
        deviceHash: deviceInfo.deviceHash,
        metadata: { reason: timerCheck.reason, elapsedMs: timerCheck.elapsedMs || 0 }
      });
      return res.status(400).json({
        error: timerCheck.reason === 'form_token_expired'
          ? 'Your form session expired. Please refresh the page and submit again.'
          : 'Please take a moment to complete the form before submitting.'
      });
    }

    // Step D: Strict SSN / Sensitive Tax ID Protection (Reject without logging sensitive text)
    const ssnCheck = detectSensitiveSsnData(body);
    if (ssnCheck.detected) {
      await logSecurityEvent({
        eventType: 'inquiry_rejected_sensitive_data',
        severity: 'warn',
        ipAddress: ip,
        deviceHash: deviceInfo.deviceHash,
        metadata: { reason: 'ssn_pattern_detected', fieldName: ssnCheck.fieldName }
      });
      return res.status(400).json({
        error: 'Security Protection: We detected a number resembling a Social Security Number (SSN) or Tax ID. For your protection, please remove it before submitting. Sensitive tax documents are collected only through our separate encrypted portal after your quote is confirmed.'
      });
    }

    // Step E: Human Security Challenge Verification
    // - Uses live Cloudflare Turnstile when production site+secret keys are configured
    // - Uses Rockwell's built-in cryptographic SVG CAPTCHA in production / browser forms otherwise
    const expectedAction = getExpectedTurnstileAction(body);
    const liveTurnstile = hasLiveTurnstileConfig();

    if (liveTurnstile && !body.captchaToken) {
      const turnstileRes = await verifyTurnstileToken({
        token: body.turnstileToken,
        remoteIp: ip,
        expectedAction
      });

      if (!turnstileRes.ok) {
        await logSecurityEvent({
          eventType: 'turnstile_failed',
          severity: turnstileRes.statusCode >= 500 ? 'error' : 'warn',
          ipAddress: ip,
          deviceHash: deviceInfo.deviceHash,
          metadata: {
            reason: turnstileRes.reason,
            expectedAction,
            errorCodes: turnstileRes.errorCodes || []
          }
        });
        return res.status(turnstileRes.statusCode).json({ error: turnstileRes.error });
      }
    } else if (body.captchaToken || process.env.NODE_ENV === 'production') {
      const captchaRes = await verifyCaptchaChallenge({
        captchaToken: body.captchaToken,
        captchaAnswer: body.captchaAnswer,
        expectedAction,
        remoteIp: ip,
        deviceHash: deviceInfo.deviceHash
      });

      if (!captchaRes.ok) {
        await logSecurityEvent({
          eventType: 'turnstile_failed',
          severity: captchaRes.statusCode >= 500 ? 'error' : 'warn',
          ipAddress: ip,
          deviceHash: deviceInfo.deviceHash,
          metadata: {
            provider: 'rockwell_captcha',
            reason: captchaRes.reason,
            expectedAction
          }
        });
        return res.status(captchaRes.statusCode).json({ error: captchaRes.error });
      }
    } else {
      const turnstileRes = await verifyTurnstileToken({
        token: body.turnstileToken,
        remoteIp: ip,
        expectedAction
      });

      if (!turnstileRes.ok) {
        await logSecurityEvent({
          eventType: 'turnstile_failed',
          severity: turnstileRes.statusCode >= 500 ? 'error' : 'warn',
          ipAddress: ip,
          deviceHash: deviceInfo.deviceHash,
          metadata: {
            reason: turnstileRes.reason,
            expectedAction,
            errorCodes: turnstileRes.errorCodes || []
          }
        });
        return res.status(turnstileRes.statusCode).json({ error: turnstileRes.error });
      }
    }

    // Step F: Gather Supplementary Risk Context & Evaluate Schema + Composite Risk Score
    let supplementaryFpMatched = false;
    let recentIpRejections = 0;
    try {
      if (fpHash) {
        const fpCheck = await db.query(
          `SELECT 1 FROM inquiry_rate_limits
           WHERE ip_address = $1 AND fp_hash = $2
             AND created_at > NOW() - INTERVAL '24 hours'
           LIMIT 1`,
          [String(ip), fpHash]
        );
        supplementaryFpMatched = fpCheck.rows.length > 0;
      }

      const rejCheck = await db.query(
        `SELECT COUNT(*)::int AS cnt FROM security_audit_logs
         WHERE ip_address = $1
           AND event_type IN ('inquiry_rejected_honeypot', 'inquiry_rejected_timing', 'turnstile_failed', 'inquiry_rejected_spam')
           AND created_at > NOW() - INTERVAL '15 minutes'`,
        [String(ip)]
      );
      recentIpRejections = rejCheck.rows[0]?.cnt || 0;
    } catch (_) {}

    const evalResult = evaluateInquirySubmission(body, {
      elapsedMs: timerCheck.elapsedMs,
      supplementaryFpMatched,
      recentIpRejections
    });

    if (!evalResult.valid) {
      await logSecurityEvent({
        eventType: 'inquiry_rejected_spam',
        severity: 'warn',
        ipAddress: ip,
        deviceHash: deviceInfo.deviceHash,
        metadata: {
          reason: evalResult.reason,
          riskScore: evalResult.riskScore || 0,
          signals: evalResult.riskSignals || []
        }
      });
      return res.status(400).json({ error: evalResult.error });
    }

    const clean = evalResult.cleanPayload;

    // Step G: Atomic Concurrency-Safe Rate Limit Enforcement & Inquiry Creation
    const client = await db.getClient();
    let savedInquiry = null;
    const formScope = resolveCooldownFormScope(clean);
    const formLabel = FORM_SCOPE_LABELS[formScope] || 'this form';
    const phoneDigits = clean.phone ? clean.phone.replace(/\D/g, '') : '';

    try {
      await client.query('BEGIN');

      // Acquire deterministic sorted PostgreSQL transactional advisory locks
      const rawLocks = [
        deriveAdvisoryLockPair('device', deviceInfo.deviceHash),
        deriveAdvisoryLockPair('email', clean.emailNormalized),
        deriveAdvisoryLockPair('ip', ip)
      ];
      if (phoneDigits.length >= 7) {
        rawLocks.push(deriveAdvisoryLockPair('phone', phoneDigits));
      }
      const lockPairs = sortAdvisoryLockPairs(rawLocks);

      for (const [classId, objId] of lockPairs) {
        await client.query('SELECT pg_advisory_xact_lock($1, $2)', [classId, objId]);
      }

      // 1. Per-Form 30-Minute Cooldown per Device (device_hash + inquiry_type)
      //    Blocks duplicate submissions to the SAME form within 30 minutes; other forms remain available.
      const deviceStatsRes = await client.query(
        `SELECT
           COUNT(*)::int AS count_30m,
           COALESCE(EXTRACT(EPOCH FROM (NOW() - MAX(created_at)))::int, 0) AS elapsed_seconds
         FROM inquiry_rate_limits
         WHERE device_hash = $1
           AND inquiry_type = $2
           AND created_at > NOW() - INTERVAL '30 minutes'`,
        [deviceInfo.deviceHash, formScope]
      );

      const { count_30m: deviceCount30m = 0, elapsed_seconds: deviceElapsedSec = 0 } = deviceStatsRes.rows[0] || {};

      if (deviceCount30m > 0) {
        const remainingMinutes = Math.max(1, Math.ceil((FORM_COOLDOWN_SECONDS - deviceElapsedSec) / 60));
        await logSecurityEvent({
          eventType: 'inquiry_rate_limited',
          severity: 'info',
          actorEmail: clean.emailNormalized,
          ipAddress: ip,
          deviceHash: deviceInfo.deviceHash,
          metadata: {
            scope: 'device_30m_cooldown',
            formScope,
            remainingMinutes
          },
          client
        });
        await client.query('COMMIT');
        return res.status(429).json({
          error: `An inquiry for ${formLabel} was recently submitted from this device. To prevent spam, submissions to the same form are limited to once every 30 minutes (please wait approximately ${remainingMinutes} minute${remainingMinutes === 1 ? '' : 's'} before submitting this form again). You may still submit a different service form.`,
          code: 'RATE_LIMIT_30M',
          formScope,
          remainingMinutes,
          followUpEmail: INQUIRY_NOTIFICATION_EMAIL
        });
      }

      // 2. Per-Form 30-Minute Cooldown per Email Address (email_normalized + inquiry_type)
      //    Blocks duplicate submissions to the SAME form within 30 minutes; other forms remain available.
      const emailStatsRes = await client.query(
        `SELECT
           COUNT(*)::int AS count_30m,
           COALESCE(EXTRACT(EPOCH FROM (NOW() - MAX(created_at)))::int, 0) AS elapsed_seconds
         FROM inquiry_rate_limits
         WHERE email_normalized = $1
           AND inquiry_type = $2
           AND created_at > NOW() - INTERVAL '30 minutes'`,
        [clean.emailNormalized, formScope]
      );

      const { count_30m: emailCount30m = 0, elapsed_seconds: emailElapsedSec = 0 } = emailStatsRes.rows[0] || {};

      if (emailCount30m > 0) {
        const remainingMinutes = Math.max(1, Math.ceil((FORM_COOLDOWN_SECONDS - emailElapsedSec) / 60));
        await logSecurityEvent({
          eventType: 'inquiry_rate_limited',
          severity: 'info',
          actorEmail: clean.emailNormalized,
          ipAddress: ip,
          deviceHash: deviceInfo.deviceHash,
          metadata: {
            scope: 'email_30m_cooldown',
            formScope,
            remainingMinutes
          },
          client
        });
        await client.query('COMMIT');
        return res.status(429).json({
          error: `An inquiry from ${clean.emailNormalized} for ${formLabel} was recently received. To prevent spam and duplicate submissions, submissions to the same form are limited to once every 30 minutes (please wait approximately ${remainingMinutes} minute${remainingMinutes === 1 ? '' : 's'}). You may still submit a different service form, or email us directly below.`,
          code: 'RATE_LIMIT_30M',
          formScope,
          remainingMinutes,
          followUpEmail: INQUIRY_NOTIFICATION_EMAIL
        });
      }

      // 3. Per-Form 30-Minute Cooldown per Phone Number (if phone provided)
      if (phoneDigits.length >= 7) {
        const phoneStatsRes = await client.query(
          `SELECT
             COUNT(*)::int AS count_30m,
             COALESCE(EXTRACT(EPOCH FROM (NOW() - MAX(irl.created_at)))::int, 0) AS elapsed_seconds
           FROM inquiry_rate_limits irl
           INNER JOIN inquiries i ON i.id = irl.inquiry_id
           WHERE regexp_replace(COALESCE(i.phone, ''), '\\D', '', 'g') = $1
             AND irl.inquiry_type = $2
             AND irl.created_at > NOW() - INTERVAL '30 minutes'`,
          [phoneDigits, formScope]
        );
        const { count_30m: phoneCount30m = 0, elapsed_seconds: phoneElapsedSec = 0 } = phoneStatsRes.rows[0] || {};
        if (phoneCount30m > 0) {
          const remainingMinutes = Math.max(1, Math.ceil((FORM_COOLDOWN_SECONDS - phoneElapsedSec) / 60));
          await logSecurityEvent({
            eventType: 'inquiry_rate_limited',
            severity: 'info',
            actorEmail: clean.emailNormalized,
            ipAddress: ip,
            deviceHash: deviceInfo.deviceHash,
            metadata: {
              scope: 'phone_30m_cooldown',
              formScope,
              remainingMinutes
            },
            client
          });
          await client.query('COMMIT');
          return res.status(429).json({
            error: `An inquiry with this phone number for ${formLabel} was recently received. To prevent spam, submissions to the same form are limited to once every 30 minutes (please wait approximately ${remainingMinutes} minute${remainingMinutes === 1 ? '' : 's'}). You may still submit a different service form, or email us directly below.`,
            code: 'RATE_LIMIT_30M',
            formScope,
            remainingMinutes,
            followUpEmail: INQUIRY_NOTIFICATION_EMAIL
          });
        }
      }

      // 4. Adaptive Shared-IP Rate Limit (protects corporate & household Wi-Fi while stopping IP floods)
      const ipStatsRes = await client.query(
        `SELECT
           COUNT(*)::int AS count_24h,
           COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '10 minutes')::int AS count_10m,
           COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 minute')::int AS count_1m
         FROM inquiry_rate_limits
         WHERE ip_address = $1 AND created_at > NOW() - INTERVAL '24 hours'`,
        [String(ip)]
      );

      const { count_24h = 0, count_10m = 0, count_1m = 0 } = ipStatsRes.rows[0] || {};
      const isSuspiciousIp = recentIpRejections >= 3;
      const maxIp24h = isSuspiciousIp ? 2 : 15;
      const maxIp10m = isSuspiciousIp ? 1 : 8;
      const maxIp1m = isSuspiciousIp ? 1 : 5;

      if (count_24h >= maxIp24h || count_10m >= maxIp10m || count_1m >= maxIp1m) {
        await logSecurityEvent({
          eventType: 'inquiry_rate_limited',
          severity: 'warn',
          actorEmail: clean.emailNormalized,
          ipAddress: ip,
          deviceHash: deviceInfo.deviceHash,
          metadata: { scope: 'adaptive_ip', count_24h, count_10m, count_1m, isSuspiciousIp },
          client
        });
        await client.query('COMMIT');
        return res.status(429).json({
          error: 'Too many submissions detected from your network recently. Please try again later or email info@rockwelltaxdigital.com directly.',
          code: 'RATE_LIMIT_IP',
          followUpEmail: INQUIRY_NOTIFICATION_EMAIL
        });
      }

      // 5. Insert Verified Inquiry + Rate Limit Entry + Audit Log Atomically
      const insertRes = await client.query(
        `INSERT INTO inquiries
          (type, name, email, phone, service_requested, details, ip_address, device_hash, risk_score)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          clean.type,
          clean.name,
          clean.email,
          clean.phone,
          clean.serviceRequested,
          JSON.stringify(clean.details),
          String(ip),
          deviceInfo.deviceHash,
          evalResult.riskScore
        ]
      );

      savedInquiry = insertRes.rows[0];

      await client.query(
        `INSERT INTO inquiry_rate_limits
          (inquiry_id, ip_address, device_hash, fp_hash, email_normalized, inquiry_type)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          savedInquiry.id,
          String(ip),
          deviceInfo.deviceHash,
          fpHash,
          clean.emailNormalized,
          formScope
        ]
      );

      await logSecurityEvent({
        eventType: 'inquiry_submitted',
        severity: 'info',
        actorEmail: clean.emailNormalized,
        ipAddress: ip,
        deviceHash: deviceInfo.deviceHash,
        targetType: 'inquiry',
        targetId: savedInquiry.id,
        metadata: {
          inquiryType: clean.type,
          formScope,
          riskScore: evalResult.riskScore
        },
        client
      });

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Error creating inquiry:', err.message);
      return res.status(500).json({ error: 'Database error saving inquiry' });
    } finally {
      client.release();
    }

    // Step H: Dispatch Client Confirmation & Exclusive info@rockwelltaxdigital.com Admin Notification
    const [clientEmailRes, adminEmailRes] = await Promise.allSettled([
      sendClientConfirmation({
        to: clean.email,
        name: clean.name,
        type: clean.type,
        details: clean.details
      }),
      sendAdminNotification({ inquiry: savedInquiry })
    ]);

    return res.status(201).json({
      success: true,
      message: 'Your inquiry has been submitted successfully. A confirmation email has been sent.',
      inquiryId: savedInquiry.id,
      emailStatus: {
        client: clientEmailRes.status === 'fulfilled' ? clientEmailRes.value : { success: false, error: 'Promise rejected' },
        admin: adminEmailRes.status === 'fulfilled' ? adminEmailRes.value : { success: false, error: 'Promise rejected' }
      }
    });
  }

  // ── 3. PATCH /api/inquiries (Update Status - Admin Only + CSRF) ──
  if (req.method === 'PATCH') {
    const auth = await verifyAdminSession(req, { requireCsrf: true });
    if (!auth.ok) {
      return res.status(auth.statusCode).json({ error: auth.error });
    }

    const body = parseBody(req) || {};
    const id = Number(body.id);
    const status = String(body.status || '').trim();

    if (!id || !Number.isInteger(id) || !ALLOWED_STATUS_UPDATES.has(status)) {
      return res.status(400).json({ error: 'Valid Inquiry ID and allowed status are required' });
    }

    try {
      const result = await db.query(
        `UPDATE inquiries
         SET status = $1, updated_at = NOW()
         WHERE id = $2
         RETURNING *`,
        [status, id]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Inquiry not found' });
      }

      await logSecurityEvent({
        eventType: 'admin_inquiry_status_changed',
        severity: 'info',
        actorEmail: auth.email,
        ipAddress: getClientIp(req),
        targetType: 'inquiry',
        targetId: id,
        metadata: { newStatus: status }
      });

      return res.status(200).json({ success: true, inquiry: result.rows[0] });
    } catch (err) {
      console.error('Error updating inquiry:', err.message);
      return res.status(500).json({ error: 'Failed to update inquiry status' });
    }
  }

  // ── 4. DELETE /api/inquiries (Delete Single Inquiry - Admin Only + Password Confirmation + CSRF) ──
  if (req.method === 'DELETE') {
    const auth = await verifyAdminSession(req, { requireCsrf: true });
    if (!auth.ok) {
      return res.status(auth.statusCode).json({ error: auth.error });
    }

    const body = parseBody(req) || {};
    const id = Number(req.query?.id || body?.id);
    const password = String(body?.password || req.query?.password || '').trim();

    if (!id || !Number.isInteger(id)) {
      return res.status(400).json({ error: 'A single numeric Inquiry ID is required for deletion.' });
    }

    if (!password) {
      return res.status(400).json({ error: 'Your admin account password is required to permanently delete an inquiry.' });
    }

    try {
      // Verify admin account password before destructive permanent deletion
      const userRes = await db.query(
        'SELECT password_hash FROM admin_users WHERE LOWER(email) = LOWER($1) LIMIT 1',
        [auth.email]
      );

      if (userRes.rows.length === 0) {
        return res.status(401).json({ error: 'Admin account not found.' });
      }

      const passwordMatch = await bcrypt.compare(password, userRes.rows[0].password_hash);
      if (!passwordMatch) {
        await logSecurityEvent({
          eventType: 'admin_inquiry_delete_failed_password',
          severity: 'warn',
          actorEmail: auth.email,
          ipAddress: getClientIp(req),
          targetType: 'inquiry',
          targetId: id
        });
        return res.status(401).json({ error: 'Incorrect account password. Deletion cancelled for security.' });
      }

      // Remove rate limit entries referencing this inquiry
      await db.query('DELETE FROM inquiry_rate_limits WHERE inquiry_id = $1', [id]).catch(() => {});

      const result = await db.query(
        'DELETE FROM inquiries WHERE id = $1 RETURNING id, type, name, email',
        [id]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Inquiry not found or already deleted.' });
      }

      await logSecurityEvent({
        eventType: 'admin_inquiry_deleted_permanently',
        severity: 'warn',
        actorEmail: auth.email,
        ipAddress: getClientIp(req),
        targetType: 'inquiry',
        targetId: id,
        metadata: {
          inquiryType: result.rows[0].type,
          clientName: result.rows[0].name,
          clientEmail: result.rows[0].email
        }
      });

      return res.status(200).json({
        success: true,
        message: `Inquiry #${id} (${result.rows[0].name}) was permanently deleted from the database.`,
        deletedId: id
      });
    } catch (err) {
      console.error('Error deleting inquiry:', err.message);
      return res.status(500).json({ error: 'Failed to delete inquiry from database.' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
};
