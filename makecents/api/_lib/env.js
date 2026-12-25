// Environment lookups. Read at call time (never cached) so a redeploy with new
// env vars, or a test that changes process.env, is picked up immediately.

function pick(...names) {
  for (const name of names) {
    const v = process.env[name];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

export function env() {
  return {
    supabaseUrl: pick('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL'),
    supabaseAnonKey: pick(
      'SUPABASE_ANON_KEY',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
      'SUPABASE_PUBLISHABLE_KEY',
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    ),
    supabaseServiceKey: pick('SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY'),
    stripeSecretKey: pick('STRIPE_SECRET_KEY'),
    plaidClientId: pick('PLAID_CLIENT_ID'),
    plaidSecret: pick('PLAID_SECRET'),
    plaidEnv: (pick('PLAID_ENV') || 'sandbox').toLowerCase(),
    plaidTokenKey: pick('PLAID_TOKEN_KEY'), // optional: AES-256-GCM key for Plaid tokens at rest
    anthropicApiKey: pick('ANTHROPIC_API_KEY'),
    cronSecret: pick('CRON_SECRET'),
    siteUrl: pick('SITE_URL').replace(/\/+$/, ''),
  };
}

// Env var groups a route can require. Each entry: [present?, name shown in `missing`].
const GROUPS = {
  supabase: (e) => [
    [e.supabaseUrl, 'SUPABASE_URL'],
    [e.supabaseServiceKey, 'SUPABASE_SERVICE_ROLE_KEY'],
  ],
  supabasePublic: (e) => [
    [e.supabaseUrl, 'SUPABASE_URL'],
    [e.supabaseAnonKey, 'SUPABASE_ANON_KEY'],
  ],
  stripe: (e) => [[e.stripeSecretKey, 'STRIPE_SECRET_KEY']],
  plaid: (e) => [
    [e.plaidClientId, 'PLAID_CLIENT_ID'],
    [e.plaidSecret, 'PLAID_SECRET'],
  ],
  cron: (e) => [[e.cronSecret, 'CRON_SECRET']],
};

/** Names of missing env vars for the given groups (deduplicated). */
export function missingEnv(groups) {
  const e = env();
  const missing = [];
  for (const g of groups) {
    for (const [value, name] of GROUPS[g](e)) {
      if (!value && !missing.includes(name)) missing.push(name);
    }
  }
  return missing;
}

/** Phase 1 is Stripe test mode only. */
export const stripeKeyIsTest = (key) => typeof key === 'string' && key.startsWith('sk_test_');

/** Phase 1 is Plaid sandbox only. */
export const plaidEnvIsSandbox = (value) => value === 'sandbox';
