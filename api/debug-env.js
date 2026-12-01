// TEMPORARY DEBUG ENDPOINT — remove after diagnosis
module.exports = (req, res) => {
  const raw = process.env.SUPABASE_DATABASE_URL || '';
  // Only show non-sensitive parts for security
  const masked = raw
    ? raw.replace(/:([^:@]+)@/, ':***@').substring(0, 120)
    : '(not set)';
  res.json({
    NODE_ENV: process.env.NODE_ENV,
    SUPABASE_DATABASE_URL_masked: masked,
    SUPABASE_DATABASE_URL_length: raw.length,
    has_percent24: raw.includes('%24'),
    has_dollar: raw.includes('$'),
    hostname_extracted: raw ? raw.replace(/.*@/, '').split('/')[0] : '(none)'
  });
};
