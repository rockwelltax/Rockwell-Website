const crypto = require('crypto');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { Resend } = require('resend');

const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const resend = RESEND_API_KEY ? new Resend(RESEND_API_KEY) : null;

// Strictly hard-lock ALL admin notifications & client reply routing exclusively to info@rockwelltaxdigital.com.
// Never allow legacy or misconfigured env vars to divert admin notifications to any other inbox.
const PRIMARY_ADMIN_EMAIL = 'info@rockwelltaxdigital.com';
const INQUIRY_NOTIFICATION_EMAIL = PRIMARY_ADMIN_EMAIL;

// Client-facing sender (used when sending confirmation emails TO external clients, with Reply-To info@rockwelltaxdigital.com)
const CLIENT_FROM_EMAIL =
  process.env.FROM_EMAIL || 'Rockwell Tax & Digital <info@rockwelltaxdigital.com>';
const FALLBACK_CLIENT_FROM_EMAIL =
  process.env.FALLBACK_FROM_EMAIL || 'Rockwell Tax & Digital <info@rockwelltax.com>';

// Dedicated Admin System Notification sender (used when sending alerts/codes TO info@rockwelltaxdigital.com).
// Using "Rockwell Website Portal <notifications@...>" prevents Microsoft 365 / Exchange Online Protection (Outlook)
// from quarantining internal alerts as User/Tenant Display-Name Impersonation or Self-Spoofing (info@ -> info@).
const ADMIN_SYSTEM_FROM_EMAIL =
  process.env.ADMIN_SYSTEM_FROM_EMAIL || 'Rockwell Website Portal <notifications@rockwelltax.com>';
const FALLBACK_ADMIN_SYSTEM_FROM_EMAIL =
  'Rockwell Website Portal <notifications@rockwelltaxdigital.com>';

const PUBLIC_SITE_URL = (process.env.PUBLIC_SITE_URL || 'https://www.rockwelltax.com').replace(/\/+$/, '');

function makeEntityRefHeader() {
  return {
    'X-Entity-Ref-ID': crypto.randomUUID()
  };
}

async function sendClientWithDomainFallback(emailPayload) {
  const primaryPayload = {
    ...emailPayload,
    from: CLIENT_FROM_EMAIL,
    headers: { ...makeEntityRefHeader(), ...(emailPayload.headers || {}) }
  };
  const res = await resend.emails.send(primaryPayload);

  if (
    res.error &&
    /not verified/i.test(String(res.error.message || '')) &&
    CLIENT_FROM_EMAIL.toLowerCase() !== FALLBACK_CLIENT_FROM_EMAIL.toLowerCase()
  ) {
    console.warn(
      `Primary client sender (${CLIENT_FROM_EMAIL}) domain not yet verified in Resend; using verified fallback (${FALLBACK_CLIENT_FROM_EMAIL}).`
    );
    return resend.emails.send({
      ...emailPayload,
      from: FALLBACK_CLIENT_FROM_EMAIL,
      replyTo: PRIMARY_ADMIN_EMAIL,
      headers: { ...makeEntityRefHeader(), ...(emailPayload.headers || {}) }
    });
  }

  return res;
}

async function sendAdminSystemEmail(emailPayload) {
  const primaryPayload = {
    ...emailPayload,
    from: ADMIN_SYSTEM_FROM_EMAIL,
    headers: { ...makeEntityRefHeader(), ...(emailPayload.headers || {}) }
  };
  const res = await resend.emails.send(primaryPayload);

  if (
    res.error &&
    /not verified/i.test(String(res.error.message || '')) &&
    ADMIN_SYSTEM_FROM_EMAIL.toLowerCase() !== FALLBACK_ADMIN_SYSTEM_FROM_EMAIL.toLowerCase()
  ) {
    return resend.emails.send({
      ...emailPayload,
      from: FALLBACK_ADMIN_SYSTEM_FROM_EMAIL,
      headers: { ...makeEntityRefHeader(), ...(emailPayload.headers || {}) }
    });
  }

  return res;
}

const INTERNAL_DETAIL_KEYS = new Set([
  '_ft',
  '_hp',
  'website_url',
  'countryCode',
  'stateCode',
  'countryName',
  'stateName',
  'manualCity',
  'turnstileToken',
  'captchaToken',
  'captchaAnswer'
]);

const DUPLICATE_ADMIN_TOP_KEYS = new Set([
  'fullName',
  'name',
  'email',
  'phone'
]);

function getInquiryTypeLabel(type) {
  switch (type) {
    case 'w2_tax':
      return 'Individual Tax Return (W-2)';
    case '1099_tax':
      return 'Self-Employed / 1099 Tax Return';
    case 'firm_support':
      return 'Tax Firm Back-Office Support';
    case 'bookkeeping':
      return 'Bookkeeping Services Inquiry';
    case 'digital_services':
      return 'Digital Services Inquiry';
    case 'general_contact':
    case 'contact':
      return 'General Contact Inquiry';
    default:
      return 'Website Inquiry';
  }
}

/**
 * Base email layout with Outlook / Exchange Online & mobile light/dark theme compatibility
 */
function wrapEmailTemplate(contentHtml, preheaderText = '') {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>Rockwell Tax &amp; Digital Strategies Inc.</title>
  <style>
    :root {
      color-scheme: light dark;
      supported-color-schemes: light dark;
    }
    body {
      margin: 0;
      padding: 0;
      background-color: #f7f5f2;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      color: #29211D;
      -webkit-font-smoothing: antialiased;
    }
    .email-container {
      max-width: 600px;
      margin: 20px auto;
      background-color: #ffffff;
      border-radius: 12px;
      overflow: hidden;
      border: 1px solid #e5dfd8;
      box-shadow: 0 4px 20px rgba(41, 33, 29, 0.06);
    }
    .email-header {
      background-color: #29211D;
      padding: 28px 24px;
      text-align: center;
      border-bottom: 3px solid #3892A9;
    }
    .email-header-title {
      color: #ffffff;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.01em;
      margin: 8px 0 2px 0;
      font-family: Georgia, serif;
    }
    .email-header-sub {
      color: #BCA18A;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 2px;
      font-weight: 600;
      margin: 0;
    }
    .email-body {
      padding: 32px 28px;
      line-height: 1.6;
      font-size: 15px;
      color: #29211D;
    }
    .email-card {
      background-color: #faf8f5;
      border: 1px solid #e8e2da;
      border-radius: 8px;
      padding: 18px 20px;
      margin: 20px 0;
    }
    .code-box {
      background-color: #29211D;
      color: #3892A9;
      font-size: 32px;
      font-weight: 700;
      letter-spacing: 8px;
      text-align: center;
      padding: 16px 20px;
      border-radius: 8px;
      margin: 24px 0;
      font-family: monospace;
      border: 2px dashed #3892A9;
    }
    .btn-primary {
      display: inline-block;
      background-color: #3892A9;
      color: #ffffff !important;
      text-decoration: none;
      padding: 12px 24px;
      border-radius: 6px;
      font-weight: 600;
      font-size: 14px;
      text-align: center;
      margin: 6px 6px;
    }
    .btn-secondary {
      display: inline-block;
      background-color: #29211D;
      color: #ffffff !important;
      text-decoration: none;
      padding: 12px 24px;
      border-radius: 6px;
      font-weight: 600;
      font-size: 14px;
      text-align: center;
      margin: 6px 6px;
    }
    .email-footer {
      background-color: #faf8f5;
      padding: 24px 28px;
      text-align: center;
      border-top: 1px solid #e8e2da;
      font-size: 12px;
      color: #7a7068;
      line-height: 1.5;
    }
    @media (prefers-color-scheme: dark) {
      body {
        background-color: #1a1614 !important;
        color: #e5dfd8 !important;
      }
      .email-container {
        background-color: #221c19 !important;
        border-color: #3d332d !important;
      }
      .email-body {
        color: #f0ebe4 !important;
      }
      .email-card {
        background-color: #2a2320 !important;
        border-color: #3d332d !important;
      }
      .email-footer {
        background-color: #1c1815 !important;
        border-color: #3d332d !important;
        color: #a3988f !important;
      }
      .email-footer p {
        color: #a3988f !important;
      }
      .code-box {
        background-color: #171311 !important;
      }
    }
    @media only screen and (max-width: 480px) {
      .email-container {
        margin: 0 !important;
        border-radius: 0 !important;
        border: none !important;
      }
      .email-body {
        padding: 24px 18px !important;
      }
    }
  </style>
</head>
<body>
  <div style="display:none;font-size:1px;color:#f7f5f2;line-height:1px;max-height:0px;max-width:0px;opacity:0;overflow:hidden;">
    ${escapeHtml(preheaderText)}
  </div>
  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0">
    <tr>
      <td align="center">
        <div class="email-container">
          <div class="email-header">
            <h1 class="email-header-title">Rockwell</h1>
            <p class="email-header-sub">Tax &amp; Digital Strategies Inc.</p>
          </div>
          <div class="email-body">
            ${contentHtml}
          </div>
          <div class="email-footer">
            <p style="margin: 0 0 8px 0; font-weight: 600; color: #29211D;">Rockwell Tax &amp; Digital Strategies Inc.</p>
            <p style="margin: 0 0 10px 0;">Clear answers &bull; Honest pricing &bull; Confidentiality &amp; compliance</p>
            <p style="margin: 0; font-size: 11px;">Note: We never ask for Social Security numbers or sensitive banking credentials through standard public web forms.</p>
          </div>
        </div>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * 1. Send Client Confirmation Email (To Client's Email, Reply-To exclusively info@rockwelltaxdigital.com)
 */
async function sendClientConfirmation({ to, name, type, details = {} }) {
  const typeLabel = getInquiryTypeLabel(type);

  const visibleEntries = Object.entries(details).filter(
    ([k, v]) => v && typeof v !== 'object' && !INTERNAL_DETAIL_KEYS.has(k)
  );

  const detailsList = visibleEntries
    .map(
      ([k, v]) =>
        `<li style="margin-bottom:6px;"><strong>${escapeHtml(formatKey(k))}:</strong> ${escapeHtml(formatDetailValue(k, v))}</li>`
    )
    .join('');

  const plainDetails = visibleEntries
    .map(([k, v]) => `- ${formatKey(k)}: ${formatDetailValue(k, v)}`)
    .join('\n');

  const body = `
    <h2 style="font-family: Georgia, serif; font-size: 20px; color: #29211D; margin-top: 0;">Thank you, ${escapeHtml(name)}</h2>
    <p>We have successfully received your inquiry for <strong>${escapeHtml(typeLabel)}</strong>.</p>
    
    <div class="email-card">
      <h3 style="margin-top:0; font-size: 14px; text-transform: uppercase; letter-spacing: 1px; color: #3892A9;">Inquiry Summary</h3>
      <ul style="margin: 8px 0 0 0; padding-left: 20px; line-height: 1.5; font-size: 14px;">
        ${detailsList || '<li>Inquiry logged with your contact details</li>'}
      </ul>
    </div>

    <h3 style="font-size: 16px; margin-bottom: 8px;">What Happens Next?</h3>
    <ol style="padding-left: 20px; line-height: 1.6; margin-top: 4px;">
      <li><strong>Information Review:</strong> Fritzie and the Rockwell team will carefully review your inquiry details.</li>
      <li><strong>Personalized Quote:</strong> We will reach out to discuss scope and provide a transparent, confirmed quote before any payment is requested.</li>
      <li><strong>Secure Document Exchange:</strong> If you proceed with tax preparation, you will receive private access to an approved, encrypted document upload portal.</li>
    </ol>

    <div class="email-card" style="border-left: 3px solid #3892A9;">
      <p style="margin: 0; font-size: 13.5px; line-height: 1.55;">
        <strong>Need to inquire about another service or update your details?</strong><br>
        Simply <strong>reply directly to this email</strong> or write to <a href="mailto:${escapeHtml(PRIMARY_ADMIN_EMAIL)}" style="color:#3892A9;">${escapeHtml(PRIMARY_ADMIN_EMAIL)}</a>.
      </p>
    </div>

    <p style="margin-bottom: 0;">Warm regards,<br><strong>Rockwell Tax &amp; Digital Strategies Team</strong></p>
  `;

  const html = wrapEmailTemplate(
    body,
    `Confirmation of your inquiry with Rockwell Tax & Digital Strategies Inc.`
  );

  const text = [
    `Rockwell Tax & Digital Strategies Inc.`,
    ``,
    `Thank you, ${name}`,
    `We have successfully received your inquiry for ${typeLabel}.`,
    ``,
    `INQUIRY SUMMARY`,
    plainDetails || `- Inquiry logged with your contact details`,
    ``,
    `WHAT HAPPENS NEXT?`,
    `1. Information Review: Fritzie and the Rockwell team will carefully review your inquiry details.`,
    `2. Personalized Quote: We will reach out to discuss scope and provide a transparent, confirmed quote before any payment is requested.`,
    `3. Secure Document Exchange: If you proceed with tax preparation, you will receive private access to an approved, encrypted document upload portal.`,
    ``,
    `Need to update your details? Simply reply to this email or contact ${PRIMARY_ADMIN_EMAIL}.`,
    ``,
    `Warm regards,`,
    `Rockwell Tax & Digital Strategies Team`
  ].join('\n');

  try {
    if (!resend) {
      console.warn('Resend is not initialized (missing RESEND_API_KEY).');
      return { success: false, error: 'Resend API key missing' };
    }

    const res = await sendClientWithDomainFallback({
      to: [to],
      replyTo: PRIMARY_ADMIN_EMAIL,
      subject: `Inquiry Received: ${typeLabel} — Rockwell Tax & Digital Strategies`,
      html,
      text
    });

    if (res.error) {
      console.error(`Resend error sending confirmation to ${to}:`, res.error.message);
      return { success: false, error: res.error.message };
    }

    return { success: true, id: res.data?.id };
  } catch (err) {
    console.error(`Failed to send confirmation email to ${to}:`, err.message);
    return { success: false, error: err.message };
  }
}

/**
 * 2. Send Admin Notification Email (Hard-locked exclusively to info@rockwelltaxdigital.com)
 *    Engineered for clean Microsoft 365 / GoDaddy Outlook Inbox placement:
 *    - Uses dedicated "Rockwell Website Portal <notifications@...>" sender (avoids M365 User/Tenant Impersonation & Self-Spoof quarantine)
 *    - Omits external free-webmail Reply-To header mismatch (avoids M365 BEC anti-phishing quarantine; includes 1-click mailto Reply button instead)
 *    - Uses clean professional subject line & well-spaced plain-text multipart alternative
 */
async function sendAdminNotification({ inquiry }) {
  const { id, name, email, phone, type, service_requested, details = {} } = inquiry;
  const typeLabel = getInquiryTypeLabel(type);
  const serviceDisplay = service_requested || typeLabel;

  const extraEntries = Object.entries(details).filter(
    ([k, v]) =>
      v &&
      typeof v !== 'object' &&
      !INTERNAL_DETAIL_KEYS.has(k) &&
      !DUPLICATE_ADMIN_TOP_KEYS.has(k)
  );

  const detailsRowsHtml = extraEntries
    .map(
      ([k, v]) =>
        `<tr><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;font-weight:600;width:36%;vertical-align:top;">${escapeHtml(formatKey(k))}</td><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;vertical-align:top;">${escapeHtml(formatDetailValue(k, v))}</td></tr>`
    )
    .join('\n        ');

  const detailsLinesText = extraEntries
    .map(([k, v]) => `${formatKey(k)}: ${formatDetailValue(k, v)}`)
    .join('\n');

  const replyMailtoHref = `mailto:${encodeURIComponent(String(email || '').trim())}?subject=${encodeURIComponent(
    `Re: Your ${typeLabel} — Rockwell Tax & Digital Strategies`
  )}`;

  const body = `
    <h2 style="font-family: Georgia, serif; font-size: 20px; color: #29211D; margin-top: 0;">New Inquiry Received</h2>
    <p>A verified client inquiry has been submitted through the Rockwell website${id ? ` (Reference #${escapeHtml(String(id))})` : ''}.</p>
    
    <div class="email-card">
      <table role="presentation" style="width:100%; border-collapse:collapse; font-size:14px;">
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;font-weight:600;width:36%;vertical-align:top;">Client Name</td><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;vertical-align:top;">${escapeHtml(name)}</td></tr>
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;font-weight:600;vertical-align:top;">Email Address</td><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;vertical-align:top;"><a href="mailto:${escapeHtml(email)}" style="color:#3892A9;">${escapeHtml(email)}</a></td></tr>
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;font-weight:600;vertical-align:top;">Phone Number</td><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;vertical-align:top;">${escapeHtml(phone || 'Not provided')}</td></tr>
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;font-weight:600;vertical-align:top;">Inquiry Category</td><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;vertical-align:top;"><strong style="color:#3892A9;">${escapeHtml(typeLabel)}</strong></td></tr>
        <tr><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;font-weight:600;vertical-align:top;">Service Requested</td><td style="padding:7px 10px;border-bottom:1px solid #e8e2da;vertical-align:top;">${escapeHtml(serviceDisplay)}</td></tr>
        ${detailsRowsHtml}
      </table>
    </div>

    <p style="text-align:center; margin: 22px 0 8px 0;">
      <a href="${replyMailtoHref}" class="btn-primary">Reply to Client &rarr;</a>
      <a href="${PUBLIC_SITE_URL}/admin" class="btn-secondary">Open Admin Dashboard</a>
    </p>
  `;

  const html = wrapEmailTemplate(body, `New website inquiry from ${name} (${typeLabel})`);

  const text = [
    `Rockwell Tax & Digital Strategies Inc. — New Website Inquiry${id ? ` (#${id})` : ''}`,
    ``,
    `A verified client inquiry has been submitted on the Rockwell website.`,
    ``,
    `Client Name: ${name}`,
    `Email Address: ${email}`,
    `Phone Number: ${phone || 'Not provided'}`,
    `Inquiry Category: ${typeLabel}`,
    `Service Requested: ${serviceDisplay}`,
    detailsLinesText,
    ``,
    `Reply to Client: mailto:${email}`,
    `Admin Dashboard: ${PUBLIC_SITE_URL}/admin`
  ]
    .filter(Boolean)
    .join('\n');

  try {
    if (!resend) {
      console.warn('Resend is not initialized (missing RESEND_API_KEY).');
      return { success: false, error: 'Resend API key missing' };
    }

    const adminRecipients = [PRIMARY_ADMIN_EMAIL];

    const res = await sendAdminSystemEmail({
      to: adminRecipients,
      subject: `New Website Inquiry: ${name} — ${typeLabel}`,
      html,
      text
    });

    if (res.error) {
      console.error(
        `Resend error sending admin notification to ${adminRecipients.join(', ')}:`,
        res.error.message
      );
      return { success: false, error: res.error.message };
    }

    return { success: true, id: res.data?.id, recipients: adminRecipients };
  } catch (err) {
    console.error('Failed to send admin notification:', err.message);
    return { success: false, error: err.message };
  }
}

/**
 * 3. Send Admin Password Reset Code (Valid for 2 minutes)
 *    Also routes a copy to info@rockwelltaxdigital.com if requested by a secondary admin login,
 *    or directly to info@rockwelltaxdigital.com when requested by the primary admin.
 */
async function sendPasswordResetCode({ to, code }) {
  const cleanTarget = String(to || '').trim() || PRIMARY_ADMIN_EMAIL;
  const recipients =
    cleanTarget.toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase()
      ? [PRIMARY_ADMIN_EMAIL]
      : [cleanTarget, PRIMARY_ADMIN_EMAIL];

  const body = `
    <h2 style="font-family: Georgia, serif; font-size: 20px; color: #29211D; margin-top: 0;">Admin Password Reset Code</h2>
    <p>A password reset was requested for the Rockwell Admin account (<strong>${escapeHtml(cleanTarget)}</strong>).</p>
    
    <p>Please enter the following 6-digit verification code to proceed:</p>
    
    <div class="code-box">
      ${escapeHtml(code)}
    </div>

    <p style="color: #b33924; font-weight: 600; text-align: center;">
      This verification code expires in 2 minutes for security.
    </p>

    <p style="font-size: 13px; color: #7a7068; margin-top: 24px;">
      If you did not initiate this request, you can safely ignore this message. Your admin password will remain unchanged.
    </p>
  `;

  const html = wrapEmailTemplate(body, `Your Rockwell Admin verification code is ${code}`);

  const text = [
    `Rockwell Tax & Digital Strategies Inc. — Admin Password Reset Code`,
    ``,
    `A password reset was requested for the Rockwell Admin account (${cleanTarget}).`,
    ``,
    `Verification Code: ${code}`,
    `(Expires in 2 minutes)`,
    ``,
    `If you did not initiate this request, you can safely ignore this message.`
  ].join('\n');

  try {
    if (!resend) {
      console.warn('Resend is not initialized (missing RESEND_API_KEY).');
      return { success: false, error: 'Resend API key missing' };
    }

    const res = await sendAdminSystemEmail({
      to: recipients,
      subject: `Rockwell Admin Verification Code: ${code}`,
      html,
      text
    });

    if (res.error) {
      console.error(`Resend error sending reset code to ${recipients.join(', ')}:`, res.error.message);
      return { success: false, error: res.error.message };
    }

    return { success: true, id: res.data?.id, recipients };
  } catch (err) {
    console.error(`Failed to send reset code to ${cleanTarget}:`, err.message);
    return { success: false, error: err.message };
  }
}

function formatDetailValue(key, val) {
  const s = String(val || '');
  if (key === 'filingStatus') {
    const map = {
      single: 'Single',
      mfj: 'Married Filing Jointly',
      mfs: 'Married Filing Separately',
      hoh: 'Head of Household',
      qss: 'Qualifying Surviving Spouse',
      'not-sure': 'Not Sure'
    };
    return map[s] || s;
  }
  return s;
}

function formatKey(key) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (l) => l.toUpperCase());
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, function (m) {
    switch (m) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return m;
    }
  });
}

module.exports = {
  PRIMARY_ADMIN_EMAIL,
  INQUIRY_NOTIFICATION_EMAIL,
  sendClientConfirmation,
  sendAdminNotification,
  sendPasswordResetCode
};
