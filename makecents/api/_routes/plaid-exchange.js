// POST /api/plaid-exchange (user) { familyId, publicToken, institutionName } — stores the access token server-side only, encrypted (AES-256-GCM).
import { route, readBody, requireConfigured, HttpError } from '../_lib/http.js';
import { requireUser, requireMember, dbError } from '../_lib/supabase.js';
import { getPlaid, plaidError } from '../_lib/plaid.js';
import { encryptToken, tokenKey } from '../_lib/token-crypto.js';

export default route(['POST'], async (req) => {
  requireConfigured(['supabase', 'plaid']);
  const plaid = getPlaid();
  const key = tokenKey(); // 503 before any Plaid call if no usable key
  const body = await readBody(req);
  const { user, sb } = await requireUser(req);
  await requireMember(sb, body.familyId, user.id);

  const publicToken = typeof body.publicToken === 'string' ? body.publicToken.trim() : '';
  if (!/^public-[A-Za-z0-9-]{8,200}$/.test(publicToken)) throw new HttpError(400, 'invalid_input', { field: 'publicToken' });
  const institutionName =
    typeof body.institutionName === 'string' ? body.institutionName.trim().slice(0, 120) || null : null;

  let data;
  try {
    ({ data } = await plaid.itemPublicTokenExchange({ public_token: publicToken }));
  } catch (err) {
    throw plaidError(err);
  }
  const { error } = await sb.from('plaid_items').upsert(
    {
      family_id: body.familyId.toLowerCase(),
      item_id: data.item_id,
      access_token: encryptToken(data.access_token, key), // AES-256-GCM at rest
      institution_name: institutionName,
    },
    { onConflict: 'item_id' },
  );
  if (error) throw dbError(error);
  return { ok: true, item_id: data.item_id, institution_name: institutionName };
});
