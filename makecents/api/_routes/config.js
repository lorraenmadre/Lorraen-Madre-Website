// GET /api/config — public values and feature flags only. Never secrets.
import { route } from '../_lib/http.js';
import { env, stripeKeyIsTest, plaidEnvIsSandbox } from '../_lib/env.js';
import { ensureSchema } from '../_lib/migrate.js';
import { startCents, monthlyCents } from '../_lib/stripe.js';

export default route(['GET'], async () => {
  const e = env();
  const supabase = Boolean(e.supabaseUrl && e.supabaseAnonKey && e.supabaseServiceKey);
  // First visit after setup: build the tables if a Postgres URL is available.
  const schema = supabase ? await ensureSchema() : null;
  return {
    supabaseUrl: e.supabaseUrl || null,
    supabaseAnonKey: e.supabaseAnonKey || null,
    schemaReady: schema ? schema.ready : null,
    pricing: { startCents: startCents(), monthlyCents: monthlyCents() },
    features: {
      supabase,
      stripe: supabase && stripeKeyIsTest(e.stripeSecretKey),
      plaid: supabase && Boolean(e.plaidClientId && e.plaidSecret) && plaidEnvIsSandbox(e.plaidEnv),
      kings: supabase && Boolean(e.anthropicApiKey),
    },
  };
});
