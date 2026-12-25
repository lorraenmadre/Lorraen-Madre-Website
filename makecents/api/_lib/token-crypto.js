// Plaid access tokens are encrypted at rest with AES-256-GCM (node:crypto only).
// Key: PLAID_TOKEN_KEY (32 bytes as 64 hex chars or base64). If unset, a key is
// derived with HKDF-SHA256 from the Supabase service role key (info
// 'makecents-plaid-token'); note that rotating that key then makes stored tokens
// unreadable (the bank must be linked again), so set PLAID_TOKEN_KEY for production.
// Stored form: 'v1:<iv b64>:<tag b64>:<ciphertext b64>'. A value without the
// 'v1:' prefix is a legacy plaintext token and is returned as is.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { env } from './env.js';
import { HttpError } from './http.js';

const PREFIX = 'v1:';
const HKDF_INFO = 'makecents-plaid-token';

function parseKey(raw) {
  const s = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, 'hex');
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) {
    const b = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (b.length === 32) return b;
  }
  return null;
}

/** The 32-byte AES key. Throws 503 if no usable key can be found or derived. */
export function tokenKey() {
  const e = env();
  if (e.plaidTokenKey) {
    const key = parseKey(e.plaidTokenKey);
    if (!key) {
      console.error('[crypto] PLAID_TOKEN_KEY must be 32 bytes (64 hex chars or base64)');
      throw new HttpError(503, 'not_configured', { missing: ['PLAID_TOKEN_KEY (32 bytes, hex or base64)'] });
    }
    return key;
  }
  if (!e.supabaseServiceKey) throw new HttpError(503, 'not_configured', { missing: ['PLAID_TOKEN_KEY'] });
  return Buffer.from(hkdfSync('sha256', e.supabaseServiceKey, Buffer.alloc(0), HKDF_INFO, 32));
}

export function encryptToken(plaintext, key = tokenKey()) {
  if (typeof plaintext !== 'string' || !plaintext) throw new TypeError('token must be a non-empty string');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

/** Decrypts a stored token. Legacy plaintext (no 'v1:' prefix) is returned unchanged. Throws on tampering / wrong key. */
export function decryptToken(stored, key) {
  if (typeof stored !== 'string' || !stored) throw new TypeError('stored token must be a non-empty string');
  if (!stored.startsWith(PREFIX)) return stored; // legacy plaintext row
  const parts = stored.slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('malformed encrypted token');
  const [iv, tag, ct] = parts.map((p) => Buffer.from(p, 'base64'));
  if (iv.length !== 12 || tag.length !== 16) throw new Error('malformed encrypted token');
  const decipher = createDecipheriv('aes-256-gcm', key ?? tokenKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

export const isEncryptedToken = (v) => typeof v === 'string' && v.startsWith(PREFIX);
