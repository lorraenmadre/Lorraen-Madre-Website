// POST /api/run-day (user) { familyId, date? } — pay due bills and refresh targets, no deposit.
import { route, readBody, requireConfigured, resolveDate } from '../_lib/http.js';
import { requireUser, requireMember } from '../_lib/supabase.js';
import { runDay } from '../_lib/run-day.js';

export default route(['POST'], async (req) => {
  requireConfigured(['supabase']);
  const body = await readBody(req);
  const { user, sb } = await requireUser(req);
  await requireMember(sb, body.familyId, user.id);
  const date = resolveDate(body.date);
  return runDay(sb, body.familyId.toLowerCase(), { date, depositCents: 0, source: 'manual', userId: user.id });
});
