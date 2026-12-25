// POST /api/plaid-link-token (user) { familyId } — Plaid Link token (sandbox).
import { route, readBody, requireConfigured } from '../_lib/http.js';
import { requireUser, requireMember } from '../_lib/supabase.js';
import { getPlaid, plaidError } from '../_lib/plaid.js';

export default route(['POST'], async (req) => {
  requireConfigured(['supabase', 'plaid']);
  const plaid = getPlaid();
  const body = await readBody(req);
  const { user, sb } = await requireUser(req);
  await requireMember(sb, body.familyId, user.id);
  try {
    const { data } = await plaid.linkTokenCreate({
      user: { client_user_id: user.id },
      client_name: 'makeCENTS',
      products: ['transactions'],
      optional_products: ['liabilities'],
      country_codes: ['US'],
      language: 'en',
    });
    return { link_token: data.link_token, expiration: data.expiration };
  } catch (err) {
    throw plaidError(err);
  }
});
