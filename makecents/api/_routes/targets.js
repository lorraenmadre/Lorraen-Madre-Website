// GET /api/targets?date=YYYY-MM-DD (bot token) — today's per-House targets for trading bots (data only).
import { route, requireConfigured, getQuery, resolveDate } from '../_lib/http.js';
import { requireBot } from '../_lib/bot.js';
import { dbError } from '../_lib/supabase.js';

export default route(['GET'], async (req) => {
  requireConfigured(['supabase']);
  const { family, sb } = await requireBot(req);
  const date = resolveDate(getQuery(req).date);

  const [housesRes, targetsRes] = await Promise.all([
    sb.from('houses').select('id, num, type').eq('family_id', family.id).order('num'),
    sb
      .from('house_targets')
      .select('house_id, target_cents, funded_cents, bot_result_cents')
      .eq('family_id', family.id)
      .eq('on_date', date),
  ]);
  if (housesRes.error) throw dbError(housesRes.error);
  if (targetsRes.error) throw dbError(targetsRes.error);
  const byHouse = new Map((targetsRes.data || []).map((t) => [t.house_id, t]));

  return {
    family: { id: family.id, name: family.name },
    date,
    houses: (housesRes.data || []).map((h) => {
      const t = byHouse.get(h.id) || {};
      const target = Number(t.target_cents || 0);
      const funded = Number(t.funded_cents || 0);
      return {
        num: h.num,
        type: h.type,
        target_cents: target,
        funded_cents: funded,
        bot_result_cents: Number(t.bot_result_cents || 0),
        gap_cents: Math.max(0, target - funded),
      };
    }),
  };
});
