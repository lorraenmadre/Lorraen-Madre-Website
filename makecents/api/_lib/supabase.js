// Supabase service-role client + auth/membership checks.
// The service key never leaves the server. Every family-scoped route must call
// requireMember() before touching that family's rows: the service client
// bypasses RLS, so this check is the only thing standing in for it.
import { createClient } from '@supabase/supabase-js';
import { env } from './env.js';
import { HttpError, bearerToken, requireUuid } from './http.js';

let testClient = null;
let cached = null;
let cachedKey = '';

/** Tests only: inject a fake admin client (pass null to clear). */
export function __setAdminClient(client) {
  testClient = client;
}

export function getAdmin() {
  if (testClient) return testClient;
  const e = env();
  const key = `${e.supabaseUrl}|${e.supabaseServiceKey}`;
  if (!cached || cachedKey !== key) {
    cached = createClient(e.supabaseUrl, e.supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    cachedKey = key;
  }
  return cached;
}

/** Validates `Authorization: Bearer <supabase access token>`. Returns { user, sb }. */
export async function requireUser(req) {
  const token = bearerToken(req);
  if (!token) throw new HttpError(401, 'unauthorized');
  const sb = getAdmin();
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, 'unauthorized');
  return { user: data.user, sb };
}

/** Throws 403 unless userId belongs to familyId. Returns the member role. */
export async function requireMember(sb, familyId, userId) {
  const fid = requireUuid(familyId, 'familyId');
  const { data, error } = await sb
    .from('family_members')
    .select('role')
    .eq('family_id', fid)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new HttpError(403, 'not_a_member');
  return data.role || 'member';
}

/** A Supabase error turned into a 500 (logged, never echoed in detail). */
export function dbError(error) {
  console.error('[api] database error:', error?.code, error?.message);
  return new HttpError(500, 'database_error');
}
