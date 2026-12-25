// One server function for every /api route (Vercel's Hobby plan allows 12 functions per deployment).
// Each route's code lives in api/_routes/; the folder's leading underscore keeps Vercel from making it a function of its own.
import r0 from './_routes/bot-results.js';
import r1 from './_routes/bot-token.js';
import r2 from './_routes/checkout-verify.js';
import r3 from './_routes/checkout.js';
import r4 from './_routes/config.js';
import r5 from './_routes/cron-daily.js';
import r6 from './_routes/deposit.js';
import r7 from './_routes/kings.js';
import r8 from './_routes/lead.js';
import r9 from './_routes/plaid-balances.js';
import r10 from './_routes/plaid-exchange.js';
import r11 from './_routes/plaid-link-token.js';
import r12 from './_routes/run-day.js';
import r13 from './_routes/subscription-status.js';
import r14 from './_routes/targets.js';

const ROUTES = {
  'bot-results': r0,
  'bot-token': r1,
  'checkout-verify': r2,
  'checkout': r3,
  'config': r4,
  'cron-daily': r5,
  'deposit': r6,
  'kings': r7,
  'lead': r8,
  'plaid-balances': r9,
  'plaid-exchange': r10,
  'plaid-link-token': r11,
  'run-day': r12,
  'subscription-status': r13,
  'targets': r14,
};

export default async function handler(req, res) {
  let name = req.query && req.query.route;
  if (Array.isArray(name)) name = name[0];
  if (!name) {
    const path = String(req.url || '').split('?')[0];
    name = path.replace(/^\/api\//, '').replace(/\/+$/, '');
  }
  const fn = Object.prototype.hasOwnProperty.call(ROUTES, name) ? ROUTES[name] : null;
  if (!fn) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'not_found' }));
    return;
  }
  return fn(req, res);
}
