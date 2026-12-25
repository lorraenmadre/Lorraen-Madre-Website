// POST /api/deposit (user) { familyId, amountCents, date? } — practice deposit, split + pay due + targets.
import { route, readBody, requireConfigured, requireCents, resolveDate } from '../_lib/http.js';
import { requireUser, requireMember } from '../_lib/supabase.js';
import { runDay } from '../_lib/run-day.js';

export default route(['POST'], async (req) => {
  requireConfigured(['supabase']);
  const body = await readBody(req);
  const { user, sb } = await requireUser(req);
  await requireMember(sb, body.familyId, user.id);
  const amountCents = requireCents(body.amountCents, 'amountCents');
  const date = resolveDate(body.date);
  return runDay(sb, body.familyId.toLowerCase(), { date, depositCents: amountCents, source: 'manual', userId: user.id });
});
