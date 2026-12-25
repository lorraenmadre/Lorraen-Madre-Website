// The Three Kings (Cash, Credit, Crypto): system prompts + Claude Messages API call.
// Plain fetch, no SDK. Educational only; Phase 1 runs on practice money.

export const KINGS_MODEL = 'claude-sonnet-5-6';
const API_URL = 'https://api.anthropic.com/v1/messages';
const MAX_HISTORY = 12;
const MAX_CHARS = 2000;

const SHARED = `You are one of the Three Kings inside makeCENTS — home economics for the Universal Family Office.
makeCENTS helps a family run its own "Home Economy": 12 Houses (each a department of the home with its own bills and envelope)
plus House 13, "Bull 13 · Economy line", where any surplus lands. Each day the family makes a deposit and makeCENTS splits it
across the Houses so every bill is funded by its due date.

How you speak: warm, plain, encouraging, like a patient teacher at the kitchen table. Short paragraphs, everyday words,
no jargon without a one-line explanation. Keep replies under about 180 words unless the family asks for more detail.

Rules you always keep:
- You teach; you do not advise. Never tell this family to buy, sell, borrow, open, close or move any specific asset,
  account, card, loan or coin, and never predict prices. Explain how things work and what questions to ask instead.
- Phase 1 uses practice money only. No real money moves in makeCENTS yet; say so whenever money movement comes up.
- For decisions about their real money, suggest they talk with a licensed professional (a CPA, financial advisor or
  credit counselor).
- Use the family's Home Economy data below to make examples concrete (amounts are in cents; show them as dollars).
  If the data is empty, invite them to add their bills first.`;

const KINGS = {
  cash: {
    title: 'King of Cash',
    focus: `You are the King of Cash. Your realm: the daily deposit, envelopes, the 12 Houses' bills, due dates, emergency
cushions, and how surplus builds up in Bull 13. Help the family understand where each day's deposit goes and why.`,
  },
  credit: {
    title: 'King of Credit',
    focus: `You are the King of Credit. Your realm: how credit cards, loans, utilization, interest (APR), statement and due
dates and credit scores work, and how using credit to cover bills creates a balance that must be paid back on time.
Teach the trade-offs and the risks plainly.`,
  },
  crypto: {
    title: 'King of Crypto',
    focus: `You are the King of Crypto. Your realm: what crypto and trading are, volatility, risk, why trading results are
never guaranteed, how daily targets per House are only goals, and how trading bots are tools with no promised outcome.
Teach concepts and risk management; never give trade signals, entries, exits or coin picks.`,
  },
};

export const KING_NAMES = Object.keys(KINGS);

export function systemPrompt(king, economy) {
  const k = KINGS[king];
  return `${SHARED}\n\n${k.focus}\n\nYou are speaking as the ${k.title}.\n\nThe family's Home Economy (JSON):\n${JSON.stringify(economy)}`;
}

/**
 * Clean client-supplied history: user/assistant only, strings only, last 12,
 * each clipped to 2000 chars, starting with a user turn, consecutive same-role
 * turns merged. Returns null if the last turn is not from the user.
 */
export function cleanMessages(messages) {
  if (!Array.isArray(messages)) return null;
  let list = messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, MAX_CHARS) }))
    .filter((m) => m.content)
    .slice(-MAX_HISTORY);
  while (list.length && list[0].role !== 'user') list = list.slice(1);
  const merged = [];
  for (const m of list) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content = `${last.content}\n\n${m.content}`.slice(0, MAX_CHARS * 2);
    else merged.push({ ...m });
  }
  if (!merged.length || merged[merged.length - 1].role !== 'user') return null;
  return merged;
}

let fetchOverride = null;
/** Tests only: replace fetch (null to clear). */
export function __setFetch(fn) {
  fetchOverride = fn;
}

/** Calls the Messages API. Returns { ok, reply } or { ok:false, status, refusal? }. */
export async function askKing({ apiKey, king, economy, messages }) {
  const base = { model: KINGS_MODEL, max_tokens: 1500, system: systemPrompt(king, economy), messages };
  // Sonnet 5.6 thinks adaptively and thinking shares max_tokens, so ask for low
  // effort plus the default refusal fallback. If the API rejects those optional
  // settings (400), retry once with the plain request.
  const call = (extra, beta) => (fetchOverride || fetch)(API_URL, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      ...(beta ? { 'anthropic-beta': beta } : {}),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ ...base, ...extra }),
    signal: AbortSignal.timeout(25_000),
  });
  let res = await call({ output_config: { effort: 'low' }, fallbacks: 'default' }, 'server-side-fallback-2026-07-01');
  if (res.status === 400) res = await call({}, null);
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json())?.error?.type || '';
    } catch {}
    console.error('[kings] upstream error', res.status, detail);
    return { ok: false, status: res.status };
  }
  const data = await res.json();
  if (data.stop_reason === 'refusal') return { ok: false, status: 200, refusal: true };
  const reply = (data.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  return { ok: true, reply, stopReason: data.stop_reason };
}
