// makeCENTS split engine.
//
// Divides a family's daily practice deposit across their Houses so every bill
// is funded by its due date. Pure functions, no dependencies, ES module.
// Works in modern browsers and Node 20+.
//
// Conventions:
//   - All money is integer cents. No floats are ever stored or returned.
//   - Dates are 'YYYY-MM-DD' strings. Math is pure calendar math done in UTC,
//     so the machine's time zone can never shift a date.

const DAY_MS = 86400000;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const pad2 = (n) => String(n).padStart(2, '0');

// Parse 'YYYY-MM-DD' into { y, m, d } (m is 1..12). Throws on bad input.
function parseISO(date) {
  if (typeof date !== 'string') throw new TypeError(`Invalid date: ${date}`);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new TypeError(`Invalid date: ${date}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) {
    throw new TypeError(`Invalid date: ${date}`);
  }
  return { y, m: mo, d };
}

// UTC milliseconds at midnight of a calendar date.
function toUTC(date) {
  const { y, m, d } = parseISO(date);
  return Date.UTC(y, m - 1, d);
}

// Calendar date string from UTC milliseconds.
function fromUTC(ms) {
  const t = new Date(ms);
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

// Number of days in month m (1..12) of year y.
function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// Money in: anything that is not a finite, positive number becomes 0.
// Fractions are rounded to whole cents.
function cents(x) {
  const n = Number(x);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

// Bills count as active unless active === false.
const isActive = (bill) => bill && bill.active !== false;

// Funding order: earliest due first, then bigger bill first, then id.
function compareBills(a, b) {
  if (a.next_due !== b.next_due) return a.next_due < b.next_due ? -1 : 1;
  if (a.amount !== b.amount) return b.amount - a.amount;
  const ia = String(a.id ?? '');
  const ib = String(b.id ?? '');
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Date math
// ---------------------------------------------------------------------------

/** addDays('2024-02-28', 1) -> '2024-02-29' */
export function addDays(date, n) {
  const days = Number(n);
  if (!Number.isInteger(days)) throw new TypeError(`addDays: n must be an integer, got ${n}`);
  return fromUTC(toUTC(date) + days * DAY_MS);
}

/** Whole days from a to b (b - a). daysBetween('2025-01-01', '2025-01-31') -> 30 */
export function daysBetween(a, b) {
  return Math.round((toUTC(b) - toUTC(a)) / DAY_MS);
}

/** The local calendar date of d (defaults to now) as 'YYYY-MM-DD'. */
export function todayISO(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * The due date after bill.next_due, by bill.frequency (default 'monthly').
 *   weekly +7 days, biweekly +14 days, once -> null.
 *   monthly / yearly keep an anchor day: bill.due_day (1..31) if given,
 *   otherwise the day of next_due; clamped to the month's length.
 *   e.g. anchor 31: Jan 31 -> Feb 28 -> Mar 31.
 */
export function advanceDue(bill) {
  const freq = bill?.frequency ?? 'monthly';
  const current = bill?.next_due;
  const { y, m, d } = parseISO(current);

  switch (freq) {
    case 'weekly':
      return addDays(current, 7);
    case 'biweekly':
      return addDays(current, 14);
    case 'once':
      return null;
    case 'monthly':
    case 'yearly': {
      const dd = Number(bill.due_day);
      const anchor = Number.isInteger(dd) && dd >= 1 && dd <= 31 ? dd : d;
      let ny = y;
      let nm = m;
      if (freq === 'monthly') {
        nm = m + 1;
        if (nm > 12) { nm = 1; ny += 1; }
      } else {
        ny = y + 1;
      }
      const day = Math.min(anchor, daysInMonth(ny, nm));
      return `${ny}-${pad2(nm)}-${pad2(day)}`;
    }
    default:
      throw new TypeError(`advanceDue: unknown frequency "${freq}"`);
  }
}

/** Normalized monthly cost in cents (weekly*52/12, biweekly*26/12, yearly/12, once 0). */
export function monthlyCents(bill) {
  const amount = cents(bill?.amount_cents);
  switch (bill?.frequency ?? 'monthly') {
    case 'weekly': return Math.round((amount * 52) / 12);
    case 'biweekly': return Math.round((amount * 26) / 12);
    case 'monthly': return amount;
    case 'yearly': return Math.round(amount / 12);
    case 'once': return 0;
    default: throw new TypeError(`monthlyCents: unknown frequency "${bill.frequency}"`);
  }
}

// ---------------------------------------------------------------------------
// The split
// ---------------------------------------------------------------------------

// Work out each active bill's daily share for `date`, sorted in funding order.
function shares(bills, date) {
  parseISO(date);
  const rows = [];
  for (const bill of bills ?? []) {
    if (!isActive(bill)) continue;
    parseISO(bill.next_due); // throws on a bad date so a bill is never silently skipped
    const amount = cents(bill.amount_cents);
    const funded = cents(bill.funded_cents);
    const remaining = Math.max(0, amount - funded);
    // Overdue bills (next_due < date) get daysLeft 1: due today.
    const daysLeft = Math.max(1, daysBetween(date, bill.next_due) + 1);
    rows.push({
      id: bill.id,
      house_id: bill.house_id,
      name: bill.name,
      next_due: bill.next_due,
      amount,
      remaining,
      daysLeft,
      dailyShare: Math.ceil(remaining / daysLeft),
      allocated: 0,
    });
  }
  rows.sort(compareBills);
  return rows;
}

/**
 * Split one day's deposit across bills.
 *
 * If the deposit covers every bill's daily share, each bill gets its share,
 * the extra pre-funds bills in due order (up to what each still needs), and
 * anything left is surplus to surplusHouseId. If it falls short, bills are
 * funded in due order, each up to its daily share, until the money runs out.
 * Allocations always add up to exactly depositCents.
 */
export function planDay({ bills = [], date, depositCents = 0, surplusHouseId = null } = {}) {
  const deposit = Number(depositCents ?? 0);
  if (!Number.isFinite(deposit) || deposit < 0) {
    throw new RangeError(`planDay: depositCents must be >= 0, got ${depositCents}`);
  }
  const total = Math.round(deposit);

  const rows = shares(bills, date);
  const required = rows.reduce((s, r) => s + r.dailyShare, 0);
  let left = total;

  if (total >= required) {
    // 1) Everyone gets today's share.
    for (const r of rows) { r.allocated = r.dailyShare; left -= r.dailyShare; }
    // 2) Extra pre-funds the earliest bills, up to what each still needs.
    for (const r of rows) {
      if (left <= 0) break;
      const room = r.remaining - r.allocated;
      const add = Math.min(room, left);
      r.allocated += add;
      left -= add;
    }
  } else {
    // Short: earliest due first, each up to its daily share.
    for (const r of rows) {
      if (left <= 0) break;
      const add = Math.min(r.dailyShare, left);
      r.allocated = add;
      left -= add;
    }
  }

  const surplus = left; // > 0 only when every bill is fully funded
  const allocations = rows
    .filter((r) => r.allocated > 0)
    .map((r) => ({ bill_id: r.id, house_id: r.house_id, amount_cents: r.allocated, kind: 'bill' }));
  if (surplus > 0) {
    allocations.push({ bill_id: null, house_id: surplusHouseId ?? null, amount_cents: surplus, kind: 'surplus' });
  }

  // Per House: target = sum of daily shares, funded = money in, gap = target - bill money.
  const perHouse = {};
  const houseRow = (id) => (perHouse[id] ??= { targetCents: 0, fundedCents: 0, gapCents: 0, billFunded: 0 });
  for (const r of rows) {
    const h = houseRow(r.house_id);
    h.targetCents += r.dailyShare;
    h.billFunded += r.allocated;
    h.fundedCents += r.allocated;
  }
  if (surplus > 0 && surplusHouseId != null) houseRow(surplusHouseId).fundedCents += surplus;
  for (const id of Object.keys(perHouse)) {
    const h = perHouse[id];
    h.gapCents = Math.max(0, h.targetCents - h.billFunded);
    delete h.billFunded;
  }

  return {
    date,
    depositCents: total,
    requiredCents: required,
    surplusCents: surplus,
    shortfallCents: Math.max(0, required - total),
    allocations,
    perBill: rows.map((r) => ({
      bill_id: r.id,
      house_id: r.house_id,
      name: r.name,
      next_due: r.next_due,
      daysLeft: r.daysLeft,
      remainingCents: r.remaining,
      dailyShareCents: r.dailyShare,
      allocatedCents: r.allocated,
    })),
    perHouse,
  };
}

/**
 * Bills due on or before `date`, with what they can pay from their funding.
 * The caller then sets funded_cents = max(0, funded - amount), takes paid
 * out of the House envelope, moves next_due, and deactivates `once` bills.
 */
export function payDue({ bills = [], date } = {}) {
  parseISO(date);
  const out = [];
  for (const bill of bills ?? []) {
    if (!isActive(bill)) continue;
    parseISO(bill.next_due);
    if (bill.next_due > date) continue; // ISO strings compare in date order
    const amount = cents(bill.amount_cents);
    const funded = cents(bill.funded_cents);
    out.push({
      bill_id: bill.id,
      house_id: bill.house_id,
      bill_name: bill.name,
      amount_due_cents: amount,
      paid_cents: Math.min(funded, amount),
      status: funded >= amount ? 'paid' : 'short',
      next_due: advanceDue(bill),
    });
  }
  return out;
}

/** What to deposit today so nothing falls behind: the sum of daily shares. */
export function requiredToday({ bills = [], date } = {}) {
  return shares(bills, date).reduce((s, r) => s + r.dailyShare, 0);
}

/**
 * One row per House (input order):
 *   { house_id, num, type, monthlyCents, dailyShareCents, billCount,
 *     nextBill: { bill_id, name, next_due, amount_cents } | null }
 * Only active bills count.
 */
export function houseSummary({ houses = [], bills = [], date } = {}) {
  const rows = shares(bills, date);
  const active = (bills ?? []).filter(isActive);
  return (houses ?? []).map((house) => {
    const mine = rows.filter((r) => r.house_id === house.id);
    const next = mine[0] ?? null; // rows are already in due order
    return {
      house_id: house.id,
      num: house.num,
      type: house.type,
      monthlyCents: active
        .filter((b) => b.house_id === house.id)
        .reduce((s, b) => s + monthlyCents(b), 0),
      dailyShareCents: mine.reduce((s, r) => s + r.dailyShare, 0),
      billCount: mine.length,
      nextBill: next
        ? { bill_id: next.id, name: next.name, next_due: next.next_due, amount_cents: next.amount }
        : null,
    };
  });
}
