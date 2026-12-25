// GET /api/cron-daily — Vercel cron. Auto deposits for every family that turned them on.
import { timingSafeEqual } from 'node:crypto';
import { route, requireConfigured, bearerToken, nyToday, HttpError } from '../_lib/http.js';
import { env } from '../_lib/env.js';
import { getAdmin, dbError } from '../_lib/supabase.js';
import { runDay } from '../_lib/run-day.js';

function sameSecret(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export default route(['GET'], async (req) => {
  requireConfigured(['cron']);
  if (!sameSecret(bearerToken(req), env().cronSecret)) throw new HttpError(401, 'unauthorized');
  requireConfigured(['supabase']);

  const sb = getAdmin();
  const date = nyToday();
  const { data: families, error } = await sb
    .from('families')
    .select('id, daily_deposit_cents')
    .eq('auto_deposit', true)
    .gt('daily_deposit_cents', 0);
  if (error) throw dbError(error);

  const summary = { date, families: (families || []).length, ran: 0, skipped: 0, failed: 0, failures: [] };
  for (const f of families || []) {
    try {
      const out = await runDay(sb, f.id, { date, depositCents: Number(f.daily_deposit_cents), source: 'auto' });
      if (out.skipped) summary.skipped += 1;
      else summary.ran += 1;
    } catch (err) {
      summary.failed += 1;
      summary.failures.push(f.id);
      console.error('[cron-daily] family failed', f.id, err?.message || err);
    }
  }
  return summary;
});
