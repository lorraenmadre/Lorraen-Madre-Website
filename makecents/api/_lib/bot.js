// Bot auth: `Authorization: Bearer <bot token>`; we store only sha256 hex.
import { createHash, randomBytes } from 'node:crypto';
import { HttpError, bearerToken } from './http.js';
import { getAdmin, dbError } from './supabase.js';

export const hashToken = (token) => createHash('sha256').update(token, 'utf8').digest('hex');
export const newBotToken = () => `mcb_${randomBytes(32).toString('base64url')}`;

/** Returns { family: { id, name }, sb } or throws 401. */
export async function requireBot(req) {
  const token = bearerToken(req);
  if (!token || token.length < 20 || token.length > 200) throw new HttpError(401, 'unauthorized');
  const sb = getAdmin();
  const { data, error } = await sb
    .from('families')
    .select('id, name')
    .eq('bot_token_hash', hashToken(token))
    .maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new HttpError(401, 'unauthorized');
  return { family: data, sb };
}
