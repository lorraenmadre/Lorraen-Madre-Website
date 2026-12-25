// Small HTTP helpers for Vercel Node functions (req/res are Node's objects,
// with Vercel's req.query / req.body helpers when present).
import { missingEnv } from './env.js';

export class HttpError extends Error {
  constructor(status, error, extra = {}) {
    super(error);
    this.status = status;
    this.body = { error, ...extra };
  }
}

export function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

/** Throws 503 { error:'not_configured', missing } when env groups are missing. */
export function requireConfigured(groups) {
  const missing = missingEnv(groups);
  if (missing.length) throw new HttpError(503, 'not_configured', { missing });
}

/**
 * Wrap a route: method guard (405 + Allow header), consistent JSON errors.
 * The inner fn returns a body (sent as 200) or calls sendJson itself and returns undefined.
 */
export function route(methods, fn) {
  const allowed = methods.map((m) => m.toUpperCase());
  return async function handler(req, res) {
    try {
      const method = (req.method || 'GET').toUpperCase();
      if (!allowed.includes(method)) {
        res.setHeader('Allow', allowed.join(', '));
        return sendJson(res, 405, { error: 'method_not_allowed', allowed });
      }
      const body = await fn(req, res);
      if (body !== undefined && !res.writableEnded) sendJson(res, 200, body);
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, err.body);
      console.error('[api] unhandled error:', err?.message || err);
      return sendJson(res, 500, { error: 'server_error' });
    }
  };
}

/** Parsed JSON body: handles object, string, Buffer, or an unread stream. */
export async function readBody(req) {
  let raw = req.body;
  if (raw === undefined && typeof req.on === 'function' && !req.readableEnded) {
    raw = await new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > 1_000_000) reject(new HttpError(413, 'body_too_large'));
        else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }
  if (raw == null || raw === '') return {};
  if (Buffer.isBuffer(raw)) raw = raw.toString('utf8');
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'invalid_json');
    }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'invalid_body');
  return raw;
}

/** Query params as a plain object (works with or without Vercel's req.query). */
export function getQuery(req) {
  if (req.query && typeof req.query === 'object') return req.query;
  try {
    return Object.fromEntries(new URL(req.url || '/', 'http://localhost').searchParams);
  } catch {
    return {};
  }
}

export function bearerToken(req) {
  const h = req.headers?.authorization || req.headers?.Authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(h).trim());
  return m ? m[1].trim() : '';
}

// ---- validation helpers ---------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

export function requireUuid(value, field) {
  if (!isUuid(value)) throw new HttpError(400, 'invalid_input', { field });
  return value.toLowerCase();
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export function isISODate(v) {
  if (typeof v !== 'string') return false;
  const m = DATE_RE.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** Today's calendar date in America/New_York as 'YYYY-MM-DD'. */
export function nyToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function dayNumber(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
}

/**
 * A request date: defaults to New York today; must be a real date within
 * [today - 31 days, today + 1 day] so clients in other zones still work.
 */
export function resolveDate(value, field = 'date') {
  const today = nyToday();
  if (value === undefined || value === null || value === '') return today;
  if (!isISODate(value)) throw new HttpError(400, 'invalid_input', { field });
  const diff = dayNumber(value) - dayNumber(today);
  if (diff > 1 || diff < -31) throw new HttpError(400, 'date_out_of_range', { field, today });
  return value;
}

/** Positive safe integer cents up to `max` (default $1,000,000.00 practice money). */
export function requireCents(value, field, { max = 100_000_000, allowZero = false } = {}) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < (allowZero ? 0 : 1) || n > max) {
    throw new HttpError(400, 'invalid_input', { field });
  }
  return n;
}

/** Site origin for redirect URLs: SITE_URL if set, else the request's host. */
export function originOf(req, siteUrl) {
  if (siteUrl) return siteUrl;
  const h = req.headers || {};
  const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim();
  if (!host) return '';
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  const proto = String(h['x-forwarded-proto'] || (local ? 'http' : 'https')).split(',')[0].trim();
  return `${proto}://${host}`;
}
