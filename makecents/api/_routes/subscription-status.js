// GET /api/subscription-status?familyId= (user, member)
// Refreshes the family's membership status from Stripe (test mode) and stores it.
// Returns { plan, subscriptionStatus } (subscriptionStatus: null | 'active' | 'past_due' | 'canceled').
// A family with no subscription answers from the database without calling Stripe.
import { route, requireConfigured, getQuery, HttpError } from '../_lib/http.js';
import { requireUser, requireMember, dbError } from '../_lib/supabase.js';
import { getStripe, mapSubscriptionStatus } from '../_lib/stripe.js';

export default route(['GET'], async (req) => {
  requireConfigured(['supabase']);
  const { familyId } = getQuery(req);
  const { user, sb } = await requireUser(req);
  await requireMember(sb, familyId, user.id);
  const fid = familyId.toLowerCase();

  const { data: fam, error } = await sb
    .from('families')
    .select('plan, subscription_status, stripe_subscription_id')
    .eq('id', fid)
    .maybeSingle();
  if (error) throw dbError(error);
  if (!fam) throw new HttpError(404, 'family_not_found');
  if (!fam.stripe_subscription_id) return { plan: fam.plan, subscriptionStatus: fam.subscription_status ?? null };

  const stripe = getStripe(); // 503 not_configured / live_key_refused
  let sub;
  try {
    sub = await stripe.subscriptions.retrieve(fam.stripe_subscription_id);
  } catch (err) {
    if (err?.statusCode === 404 || err?.code === 'resource_missing') {
      sub = { status: 'canceled' }; // gone from Stripe (e.g. test data cleared)
    } else {
      console.error('[stripe] subscription retrieve failed', err?.code || err?.message);
      throw new HttpError(502, 'stripe_error');
    }
  }
  const status = mapSubscriptionStatus(sub.status);
  if (status !== (fam.subscription_status ?? null)) {
    const upd = await sb.from('families').update({ subscription_status: status }).eq('id', fid);
    if (upd.error) throw dbError(upd.error);
  }
  return { plan: fam.plan, subscriptionStatus: status };
});
