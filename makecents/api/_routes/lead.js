// POST /api/lead (public) { name, email, message, website } — demo requests. `website` is a honeypot.
import { route, readBody, requireConfigured, HttpError } from '../_lib/http.js';
import { getAdmin, dbError } from '../_lib/supabase.js';

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)+$/;
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max) : '');

export default route(['POST'], async (req) => {
  requireConfigured(['supabase']);
  const body = await readBody(req);

  // Bots fill every field; pretend success so they move on.
  if (typeof body.website === 'string' ? body.website.trim() : body.website) return { ok: true };

  const email = clean(body.email, 254).toLowerCase();
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'invalid_input', { field: 'email' });
  const name = clean(body.name, 120) || null;
  const message = clean(body.message, 4000) || null;

  const { error } = await getAdmin().from('leads').insert({ name, email, message, source: 'makecents' });
  if (error) throw dbError(error);
  return { ok: true };
});
