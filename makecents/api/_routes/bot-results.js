// POST /api/bot-results (bot token) { date, results:[{ house, amount_cents }] } — records results only; no money moves.
import { route, readBody, requireConfigured, resolveDate, HttpError } from '../_lib/http.js';
import { requireBot } from '../_lib/bot.js';
import { dbError } from '../_lib/supabase.js';

const LIMIT = 100_000_000; // +/- $1,000,000.00

export default route(['POST'], async (req) => {
  requireConfigured(['supabase']);
  const body = await readBody(req);
  const { family, sb } = await requireBot(req);
  const date = resolveDate(body.date);

  const results = body.results;
  if (!Array.isArray(results) || results.length === 0 || results.length > 13) {
    throw new HttpError(400, 'invalid_input', { field: 'results' });
  }
  const byNum = new Map();
  for (const r of results) {
    const house = Number(r?.house);
    const amount = Number(r?.amount_cents);
    if (!Number.isInteger(house) || house < 1 || house > 13) throw new HttpError(400, 'invalid_input', { field: 'results.house' });
    if (!Number.isSafeInteger(amount) || Math.abs(amount) > LIMIT) {
      throw new HttpError(400, 'invalid_input', { field: 'results.amount_cents' });
    }
    byNum.set(house, amount); // last one wins for a repeated House
  }

  const [housesRes, targetsRes] = await Promise.all([
    sb.from('houses').select('id, num').eq('family_id', family.id),
    sb
      .from('house_targets')
      .select('house_id, target_cents, funded_cents')
      .eq('family_id', family.id)
      .eq('on_date', date),
  ]);
  if (housesRes.error) throw dbError(housesRes.error);
  if (targetsRes.error) throw dbError(targetsRes.error);
  const existing = new Map((targetsRes.data || []).map((t) => [t.house_id, t]));
  const now = new Date().toISOString();

  const rows = [];
  for (const h of housesRes.data || []) {
    if (!byNum.has(h.num)) continue;
    const prev = existing.get(h.id);
    rows.push({
      family_id: family.id,
      house_id: h.id,
      on_date: date,
      target_cents: Number(prev?.target_cents || 0),
      funded_cents: Number(prev?.funded_cents || 0),
      bot_result_cents: byNum.get(h.num),
      updated_at: now,
    });
  }
  if (rows.length) {
    const { error } = await sb.from('house_targets').upsert(rows, { onConflict: 'family_id,house_id,on_date' });
    if (error) throw dbError(error);
  }
  return { ok: true, date, updated: rows.length };
});
