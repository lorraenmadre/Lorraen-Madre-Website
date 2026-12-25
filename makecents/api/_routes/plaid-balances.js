// GET /api/plaid-balances?familyId= (user) — read-only balances; access tokens never leave the server.
import { route, requireConfigured, getQuery } from '../_lib/http.js';
import { requireUser, requireMember, dbError } from '../_lib/supabase.js';
import { getPlaid } from '../_lib/plaid.js';
import { decryptToken, tokenKey } from '../_lib/token-crypto.js';

export default route(['GET'], async (req) => {
  requireConfigured(['supabase', 'plaid']);
  const plaid = getPlaid();
  const key = tokenKey();
  const { familyId } = getQuery(req);
  const { user, sb } = await requireUser(req);
  await requireMember(sb, familyId, user.id);

  const { data: items, error } = await sb
    .from('plaid_items')
    .select('item_id, access_token, institution_name')
    .eq('family_id', familyId.toLowerCase());
  if (error) throw dbError(error);

  const accounts = [];
  const errors = [];
  await Promise.all(
    (items || []).map(async (item) => {
      let accessToken;
      try {
        accessToken = decryptToken(item.access_token, key); // legacy plaintext rows still work
      } catch {
        console.error('[plaid] could not decrypt token for an item');
        errors.push({ institution: item.institution_name || null, error_code: 'token_unreadable' });
        return;
      }
      try {
        const { data } = await plaid.accountsBalanceGet({ access_token: accessToken });
        for (const a of data.accounts || []) {
          accounts.push({
            institution: item.institution_name || null,
            name: a.name,
            mask: a.mask ?? null,
            type: a.type,
            subtype: a.subtype ?? null,
            current: a.balances?.current ?? null,
            available: a.balances?.available ?? null,
            limit: a.balances?.limit ?? null,
            iso_currency_code: a.balances?.iso_currency_code ?? a.balances?.unofficial_currency_code ?? null,
          });
        }
      } catch (err) {
        const code = err?.response?.data?.error_code || 'unknown';
        console.error('[plaid] balance error', code);
        errors.push({ institution: item.institution_name || null, error_code: code });
      }
    }),
  );
  return errors.length ? { accounts, errors } : { accounts };
});
