// Stripe client, test mode only in Phase 1.
// Membership: $22.00 to start (one-time item on the first invoice) + $2.00 a month.
import Stripe from 'stripe';
import { env, stripeKeyIsTest } from './env.js';
import { HttpError, requireConfigured } from './http.js';

// Prices are settings, not code: START_PRICE_CENTS (default 2200) and MONTHLY_PRICE_CENTS
// (default 200; set 0 for a one-time start with no monthly fee). Read at call time.
const cents = (v, d) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : d; };
export const startCents = () => Math.max(50, cents(process.env.START_PRICE_CENTS, 2200));
export const monthlyCents = () => cents(process.env.MONTHLY_PRICE_CENTS, 200);
export const START_CENTS = 2200; // default, kept for tests/back-compat
export const START_NAME = 'makeCENTS Home Economy start';
export const MONTHLY_CENTS = 200; // default, kept for tests/back-compat
export const MEMBERSHIP_NAME = 'makeCENTS membership';
/** First invoice of a new membership: the start plus the first month. */
export const firstInvoiceCents = () => startCents() + monthlyCents();
export const FIRST_INVOICE_CENTS = START_CENTS + MONTHLY_CENTS;

/** Back-compat (Phase 1 one-time $22 checkout). */
export const PRICE_CENTS = START_CENTS;
export const PRODUCT_NAME = 'makeCENTS Home Economy (Founding Castle)';

let testStripe = null;
/** Tests only: inject a fake Stripe client (null to clear). */
export function __setStripe(client) {
  testStripe = client;
}

export function getStripe() {
  requireConfigured(['stripe']);
  const key = env().stripeSecretKey;
  if (!stripeKeyIsTest(key)) throw new HttpError(503, 'live_key_refused');
  return testStripe || new Stripe(key, { maxNetworkRetries: 1, timeout: 20_000 });
}

/**
 * Stripe subscription status -> the families.subscription_status we store
 * (null | 'active' | 'past_due' | 'canceled').
 */
export function mapSubscriptionStatus(stripeStatus) {
  switch (stripeStatus) {
    case 'active':
    case 'trialing':
      return 'active';
    case 'past_due':
    case 'unpaid':
    case 'incomplete':
    case 'paused':
      return 'past_due';
    case 'canceled':
    case 'incomplete_expired':
      return 'canceled';
    default:
      return null;
  }
}

/** A Stripe expandable field (string id or object) -> its id, or null. */
export const stripeId = (v) => (typeof v === 'string' ? v : v && typeof v.id === 'string' ? v.id : null);
