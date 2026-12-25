// POST /api/checkout-verify (user) { sessionId }
// If the Checkout Session is paid and its family is the user's: record the purchase,
// set plan 'founding' and, for a membership (subscription) session, store the
// subscription: subscription_status 'active', stripe_customer_id, stripe_subscription_id.
// Older one-time $22 sessions (mode 'payment') are still accepted.
import { route, readBody, requireConfigured, HttpError, isUuid } from '../_lib/http.js';
import { requireUser, requireMember, dbError } from '../_lib/supabase.js';
import { getStripe, startCents, firstInvoiceCents, stripeId } from '../_lib/stripe.js';

export default route(['POST'], async (req) => {
  requireConfigured(['supabase', 'stripe']);
  const stripe = getStripe();
  const body = await readBody(req);
  const { user, sb } = await requireUser(req);

  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
  if (!/^cs_(test|live)_[A-Za-z0-9]{8,200}$/.test(sessionId)) throw new HttpError(400, 'invalid_input', { field: 'sessionId' });

  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch (err) {
    if (err?.statusCode === 404 || err?.code === 'resource_missing') throw new HttpError(404, 'session_not_found');
    throw err;
  }

  const familyId = session.client_reference_id;
  if (!isUuid(familyId)) throw new HttpError(400, 'session_has_no_family');
  await requireMember(sb, familyId, user.id); // 403 unless this family is theirs

  const isSubscription = session.mode === 'subscription';
  const minCents = isSubscription ? firstInvoiceCents() : startCents();
  const subscriptionId = isSubscription ? stripeId(session.subscription) : null;
  const paid =
    session.payment_status === 'paid' &&
    (!isSubscription || (session.status === 'complete' && Boolean(subscriptionId))) &&
    session.currency === 'usd' &&
    Number(session.amount_total) >= minCents &&
    session.livemode === false;
  if (!paid) return { paid: false, status: session.payment_status || session.status || 'unknown' };

  const fid = familyId.toLowerCase();
  const up = await sb.from('purchases').upsert(
    {
      family_id: fid,
      user_id: user.id,
      stripe_session_id: session.id,
      amount_cents: Number(session.amount_total),
      status: 'paid',
    },
    { onConflict: 'stripe_session_id' },
  );
  if (up.error) throw dbError(up.error);

  const patch = { plan: 'founding' };
  if (isSubscription) {
    patch.subscription_status = 'active';
    patch.stripe_customer_id = stripeId(session.customer);
    patch.stripe_subscription_id = subscriptionId;
  }
  const fam = await sb.from('families').update(patch).eq('id', fid);
  if (fam.error) throw dbError(fam.error);
  return { paid: true, familyId: fid, plan: 'founding', subscriptionStatus: isSubscription ? 'active' : null };
});
