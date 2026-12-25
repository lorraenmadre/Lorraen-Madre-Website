// POST /api/checkout (user) { familyId, from?: 'wishopoly' }
// Stripe TEST mode only. Creates a subscription Checkout Session:
//   $2.00/month "makeCENTS membership" + one-time $22.00 "makeCENTS Home Economy start"
//   (the one-time item is charged on the first invoice only). Returns { url }.
import { route, readBody, requireConfigured, originOf, HttpError } from '../_lib/http.js';
import { env } from '../_lib/env.js';
import { requireUser, requireMember, dbError } from '../_lib/supabase.js';
import { getStripe, startCents, START_NAME, monthlyCents, MEMBERSHIP_NAME } from '../_lib/stripe.js';

const SOURCES = new Set(['wishopoly']);

export default route(['POST'], async (req) => {
  requireConfigured(['supabase', 'stripe']);
  const stripe = getStripe(); // refuses non-test keys before any auth/network work
  const body = await readBody(req);
  const { user, sb } = await requireUser(req);
  await requireMember(sb, body.familyId, user.id);
  const familyId = body.familyId.toLowerCase();
  const source = typeof body.from === 'string' && SOURCES.has(body.from.trim().toLowerCase()) ? body.from.trim().toLowerCase() : 'makecents';

  const { data: fam, error } = await sb
    .from('families')
    .select('subscription_status, stripe_customer_id')
    .eq('id', familyId)
    .maybeSingle();
  if (error) throw dbError(error);
  if (fam?.subscription_status === 'active') throw new HttpError(409, 'already_subscribed');

  const origin = originOf(req, env().siteUrl);
  if (!origin) throw new HttpError(500, 'no_origin');

  const metadata = { family_id: familyId, user_id: user.id, source };
  const monthly = monthlyCents();
  const start = startCents();
  const startItem = { quantity: 1, price_data: { currency: 'usd', unit_amount: start, product_data: { name: START_NAME } } };
  const common = {
    client_reference_id: familyId,
    metadata,
    success_url: `${origin}/economy?paid={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/economy?canceled=1`,
  };
  const session = monthly > 0
    ? await stripe.checkout.sessions.create({
        mode: 'subscription',
        line_items: [
          { quantity: 1, price_data: { currency: 'usd', unit_amount: monthly, recurring: { interval: 'month' }, product_data: { name: MEMBERSHIP_NAME } } },
          startItem,
        ],
        ...(fam?.stripe_customer_id ? { customer: fam.stripe_customer_id } : { customer_email: user.email || undefined }),
        subscription_data: { metadata },
        ...common,
      })
    : await stripe.checkout.sessions.create({
        mode: 'payment',
        line_items: [startItem],
        ...(fam?.stripe_customer_id ? { customer: fam.stripe_customer_id } : { customer_email: user.email || undefined }),
        ...common,
      });
  return { url: session.url };
});
