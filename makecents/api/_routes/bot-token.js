// POST /api/bot-token (user, owner only) { familyId? } — new bot token, shown once.
import { route, readBody, requireConfigured, HttpError, requireUuid } from '../_lib/http.js';
import { requireUser, requireMember, dbError } from '../_lib/supabase.js';
import { hashToken, newBotToken } from '../_lib/bot.js';

export default route(['POST'], async (req) => {
  requireConfigured(['supabase']);
  const body = await readBody(req);
  const { user, sb } = await requireUser(req);

  let familyId = body.familyId;
  if (familyId == null || familyId === '') {
    const { data, error } = await sb.from('families').select('id').eq('owner', user.id).limit(1).maybeSingle();
    if (error) throw dbError(error);
    if (!data) throw new HttpError(404, 'no_family');
    familyId = data.id;
  }
  familyId = requireUuid(familyId, 'familyId');
  const role = await requireMember(sb, familyId, user.id);
  if (role !== 'owner') throw new HttpError(403, 'owner_only');

  const token = newBotToken();
  const { error } = await sb.from('families').update({ bot_token_hash: hashToken(token) }).eq('id', familyId);
  if (error) throw dbError(error);
  return { familyId, token, note: 'Shown once. Store it in your bot; making a new one replaces this one.' };
});
