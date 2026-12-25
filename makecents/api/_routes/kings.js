// POST /api/kings (user) { familyId, king:'cash'|'credit'|'crypto', messages:[{role,content}] } — teaching chat.
import { route, readBody, requireConfigured, HttpError, nyToday } from '../_lib/http.js';
import { env } from '../_lib/env.js';
import { requireUser, requireMember, dbError } from '../_lib/supabase.js';
import { KING_NAMES, cleanMessages, askKing } from '../_lib/kings.js';

export default route(['POST'], async (req) => {
  requireConfigured(['supabase']);
  const body = await readBody(req);
  const { user, sb } = await requireUser(req);
  await requireMember(sb, body.familyId, user.id);

  const apiKey = env().anthropicApiKey;
  if (!apiKey) {
    throw new HttpError(501, 'kings_not_configured', {
      message: 'The Kings are still on their way. Chat turns on once the Claude API key is added.',
    });
  }
  const king = String(body.king || '').toLowerCase();
  if (!KING_NAMES.includes(king)) throw new HttpError(400, 'invalid_input', { field: 'king' });
  const messages = cleanMessages(body.messages);
  if (!messages) throw new HttpError(400, 'invalid_input', { field: 'messages' });

  const familyId = body.familyId.toLowerCase();
  const today = nyToday();
  const [housesRes, billsRes, targetsRes] = await Promise.all([
    sb.from('houses').select('id, num, type, envelope_cents').eq('family_id', familyId).order('num'),
    sb
      .from('bills')
      .select('house_id, name, amount_cents, frequency, next_due')
      .eq('family_id', familyId)
      .eq('active', true)
      .order('next_due')
      .limit(60),
    sb.from('house_targets').select('house_id, target_cents, funded_cents, bot_result_cents').eq('family_id', familyId).eq('on_date', today),
  ]);
  for (const r of [housesRes, billsRes, targetsRes]) if (r.error) throw dbError(r.error);
  const numOf = new Map((housesRes.data || []).map((h) => [h.id, h.num]));

  const economy = {
    today,
    houses: (housesRes.data || []).map((h) => ({ num: h.num, type: h.type, envelope_cents: Number(h.envelope_cents || 0) })),
    bills: (billsRes.data || []).map((b) => ({
      house: numOf.get(b.house_id) ?? null,
      name: b.name,
      amount_cents: Number(b.amount_cents),
      frequency: b.frequency,
      next_due: b.next_due,
    })),
    targets_today: (targetsRes.data || []).map((t) => ({
      house: numOf.get(t.house_id) ?? null,
      target_cents: Number(t.target_cents || 0),
      funded_cents: Number(t.funded_cents || 0),
      bot_result_cents: Number(t.bot_result_cents || 0),
    })),
  };

  let out;
  try {
    out = await askKing({ apiKey, king, economy, messages, });
  } catch (err) {
    console.error('[kings] request failed', err?.name || err?.message);
    throw new HttpError(502, 'kings_unavailable', { message: 'The Kings could not answer just now. Please try again.' });
  }
  if (out.refusal) {
    return { king, reply: "That's one I can't help with here. Try asking it another way, or pick a different topic." };
  }
  if (!out.ok) {
    throw new HttpError(502, 'kings_unavailable', { message: 'The Kings could not answer just now. Please try again.' });
  }
  return { king, reply: out.reply };
});
