// makeCENTS money cycle engine.
//
// Models a family's infinite-banking money cycle with PRACTICE NUMBERS ONLY.
// Nothing here places trades or moves real money. Pure functions, no
// dependencies, ES module. Works in modern browsers and Node 20+.
//
// The seven steps (names shared with the Wishopoly rulebook, keep exactly):
//   1 Where you are · 2 Fund the policy · 3 Borrow · 4 Fill the account ·
//   5 Houses pay by card · 6 Profits pay the cards · 7 Extra moves up
//
// Conventions:
//   - All money is integer cents. No floats are ever stored or returned.
//   - Dates are 'YYYY-MM-DD' strings. Math is pure calendar math done in UTC,
//     so the machine's time zone can never shift a date.
//   - A due day past the end of a month (e.g. 31 in February) lands on that
//     month's last day.
//   - Every public function deep-clones its input first and never mutates it.
//   - Deterministic: the same state always gives the same answer.
//
// Rules chosen where the plan leaves a detail open (each is repeated next to
// the code that uses it):
//   - "First occurrence": an item's first date is its startDate if it has one,
//     else the first date on/after state.startDate whose day-of-month is its
//     dueDay (expenses) or day (income), clamped to the month's last day.
//     Weekly/biweekly repeat every 7/14 days from that first date, yearly on
//     the same month each year, once only on that date. Monthly items are due
//     on their day every month (never before their startDate, if given).
//   - Interest (policy loan and cards) accrues daily as balance × APR / 365.
//     Fractions of a cent are carried forward privately and posted as whole
//     cents once they add up, so small balances still accrue.
//   - A card's starting balance is treated as not yet due (no interest) until
//     its first due date. Card interest accrues only on what was left unpaid
//     on a due date (plus interest already added to it), until a later due
//     date pays it off.
//   - Income landing in 'extra' joins the profits pool (so it can help pay a
//     card due soon, then moves up). Income landing in 'house:<num>' pays down
//     that House's card first; anything left lands in the account.
//   - Manual trading days are clamped at 0 (losses are not modelled; enter 0
//     for a losing day).
//   - The daily trading target is worked out once from the starting state.
//   - The loan paydown in step 7 repays the borrowPlan's policy first, then
//     the other policies in list order. Destination shares round down; when
//     they add up to 100% the last one gets the leftover rounding cents.
//   - Step 7's "next 7 days" means cards whose due date falls on any of the
//     next 7 days (not today); their whole current balance is held back.

const DAY_MS = 86400000;
const AVG_DAYS_PER_MONTH = 30.4375; // 365.25 / 12
const HOURS_PER_MONTH = 730;        // 8760 / 12
const EPS = 1e-9;                   // guards Math.floor against float noise

export const STEP_NAMES = Object.freeze({
  1: 'Where you are',
  2: 'Fund the policy',
  3: 'Borrow',
  4: 'Fill the account',
  5: 'Houses pay by card',
  6: 'Profits pay the cards',
  7: 'Extra moves up',
});

export const HOUSE_NAMES = Object.freeze([
  'Family Business', 'Treasury', 'Telecom', 'Real Estate', 'Operations',
  'Health Department', 'Partnerships', 'Insurance', 'Education & Travel',
  'Media & Reputation', 'Foundation', 'Dreams & Products',
]);

const EXPENSE_FREQUENCIES = ['monthly', 'weekly', 'yearly', 'once'];
const INCOME_FREQUENCIES = ['monthly', 'biweekly', 'weekly', 'once'];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const pad2 = (n) => String(n).padStart(2, '0');

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// Parse 'YYYY-MM-DD' into { y, m, d }, or null when it is not a real date.
function parseISO(date) {
  if (typeof date !== 'string') return null;
  const r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!r) return null;
  const y = Number(r[1]);
  const m = Number(r[2]);
  const d = Number(r[3]);
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

function mustParse(date) {
  const p = parseISO(date);
  if (!p) throw new TypeError(`Invalid date: ${date}`);
  return p;
}

const isISODate = (s) => parseISO(s) !== null;
const iso = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;

function toUTC(date) {
  const { y, m, d } = mustParse(date);
  return Date.UTC(y, m - 1, d);
}

function fromUTC(ms) {
  const t = new Date(ms);
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

function addDays(date, n) {
  return fromUTC(toUTC(date) + n * DAY_MS);
}

function daysBetween(a, b) {
  return Math.round((toUTC(b) - toUTC(a)) / DAY_MS);
}

function todayUTC() {
  return fromUTC(Date.now());
}

// The real calendar day a "due day" lands on in month m of year y.
function clampDay(y, m, day) {
  const n = Math.floor(Number(day));
  const want = Number.isFinite(n) && n >= 1 ? n : 1;
  return Math.min(want, daysInMonth(y, m));
}

// Is `date` the (clamped) `day` of its month?
function isDayOfMonth(date, day) {
  const { y, m, d } = mustParse(date);
  return d === clampDay(y, m, day);
}

// First date on/after `fromDate` that is the (clamped) `day` of its month.
function firstOccurrence(fromDate, day) {
  let { y, m } = mustParse(fromDate);
  for (let i = 0; i < 24; i++) {
    const cand = iso(y, m, clampDay(y, m, day));
    if (cand >= fromDate) return cand;
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return fromDate; // unreachable: some month within two years always matches
}

// Is a recurring item due on `date`? dayKey is 'dueDay' or 'day'.
function isDueOn(item, dayKey, date, simStart) {
  const freq = item.frequency || 'monthly';
  const day = item[dayKey] ?? 1;
  const start = isISODate(item.startDate) ? item.startDate : null;
  if (freq === 'monthly') {
    if (start && date < start) return false;
    return isDayOfMonth(date, day);
  }
  const anchor = start || firstOccurrence(simStart, day);
  if (date < anchor) return false;
  if (freq === 'once') return date === anchor;
  if (freq === 'weekly') return daysBetween(anchor, date) % 7 === 0;
  if (freq === 'biweekly') return daysBetween(anchor, date) % 14 === 0;
  if (freq === 'yearly') {
    const a = mustParse(anchor);
    const t = mustParse(date);
    return t.m === a.m && t.d === clampDay(t.y, t.m, day);
  }
  return false;
}

// Monthly normalization: weekly ×52/12, biweekly ×26/12, yearly /12, once → 0.
function monthlyAmount(amountCents, frequency) {
  const a = intCents(amountCents);
  switch (frequency || 'monthly') {
    case 'monthly': return a;
    case 'weekly': return Math.round((a * 52) / 12);
    case 'biweekly': return Math.round((a * 26) / 12);
    case 'yearly': return Math.round(a / 12);
    default: return 0; // 'once' only shows up in simulate, on its date
  }
}

// Money in: non-finite becomes 0, fractions round to whole cents.
function intCents(x) {
  const n = Number(x);
  return Number.isFinite(n) ? Math.round(n) : 0;
}
const posCents = (x) => Math.max(0, intCents(x));
const num = (x, dflt) => (Number.isFinite(Number(x)) && x !== null && x !== '' ? Number(x) : dflt);

function clone(x) {
  if (typeof structuredClone === 'function') return structuredClone(x);
  return JSON.parse(JSON.stringify(x));
}

// "$120", "$1,234.56", "-$5".
function fmt(c) {
  const v = Math.round(c);
  const sign = v < 0 ? '-' : '';
  const a = Math.abs(v);
  const dollars = Math.floor(a / 100).toLocaleString('en-US');
  const rest = a % 100;
  return `${sign}$${dollars}${rest ? '.' + pad2(rest) : ''}`;
}

const sumValues = (obj) => Object.values(obj).reduce((s, v) => s + v, 0);
const policiesOf = (s) => (Array.isArray(s.policies) ? s.policies : []);
const housesOf = (s) => (Array.isArray(s.houses) ? s.houses : []);
const incomeOf = (s) => (Array.isArray(s.income) ? s.income : []);
const extraOf = (s) => (Array.isArray(s.extra) ? s.extra : []);
const expensesOf = (h) => (Array.isArray(h.expenses) ? h.expenses : []);
const houseLabel = (h) => (h.name ? h.name : `House ${h.num}`);
const policyLabel = (p) => (p.name ? p.name : 'the policy');

// ---------------------------------------------------------------------------
// defaultState
// ---------------------------------------------------------------------------

export function defaultState(startDate) {
  const start = isISODate(startDate) ? startDate : todayUTC();
  return {
    version: 1,
    practice: true,
    startDate: start,
    account: { name: 'Family account', balanceCents: 0 },
    policies: [],
    borrowPlan: null,
    houses: HOUSE_NAMES.map((name, i) => ({ num: i + 1, name, card: null, expenses: [] })),
    income: [],
    trading: { mode: 'target', targetPct: 1.0, manual: {} },
    loanPaydownPct: 0,
    extra: [
      { id: 'investments', name: 'Investments', pct: 0.7 },
      { id: 'reserve', name: 'Reserve', pct: 0.3 },
    ],
    goals: { monthlyPassiveIncomeCents: 0, investmentsCents: 0 },
  };
}

// ---------------------------------------------------------------------------
// validate (never throws)
// ---------------------------------------------------------------------------

export function validate(state) {
  const errors = [];
  const err = (path, message) => errors.push({ path, message });
  try {
    checkState(state, err);
  } catch (e) {
    err('', `Could not read the plan: ${e && e.message ? e.message : String(e)}`);
  }
  return { ok: errors.length === 0, errors };
}

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isNonNegInt = (x) => Number.isInteger(x) && x >= 0;
const isPct = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
const isDay = (x) => Number.isInteger(x) && x >= 1 && x <= 31;
const isApr = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100;
const isText = (x) => typeof x === 'string' && x.trim() !== '';

function checkState(s, err) {
  if (!isObj(s)) { err('', 'The plan must be an object.'); return; }
  if (s.version !== 1) err('version', 'version must be 1.');
  if (s.practice !== true) err('practice', 'practice must be true (practice numbers only).');
  if (!isISODate(s.startDate)) err('startDate', "startDate must be a real date 'YYYY-MM-DD'.");

  if (!isObj(s.account)) err('account', 'account is required.');
  else {
    if (!Number.isInteger(s.account.balanceCents)) err('account.balanceCents', 'Must be whole cents.');
    if (s.account.name !== undefined && typeof s.account.name !== 'string') err('account.name', 'Must be text.');
  }

  const ids = new Set();
  const uniqueId = (id, path) => {
    if (!isText(id)) { err(path, 'id is required.'); return; }
    if (ids.has(id)) err(path, `id "${id}" is used twice.`);
    ids.add(id);
  };

  // Policies
  const policyIds = new Set();
  if (!Array.isArray(s.policies)) err('policies', 'policies must be a list.');
  else s.policies.forEach((p, i) => {
    const at = `policies[${i}]`;
    if (!isObj(p)) { err(at, 'Each policy must be an object.'); return; }
    uniqueId(p.id, `${at}.id`);
    if (isText(p.id)) policyIds.add(p.id);
    if (p.name !== undefined && typeof p.name !== 'string') err(`${at}.name`, 'Must be text.');
    for (const k of ['monthlyPremiumCents', 'monthlyOverfundCents', 'cashValueCents', 'loanBalanceCents']) {
      if (!isNonNegInt(p[k])) err(`${at}.${k}`, 'Must be whole cents, 0 or more.');
    }
    for (const k of ['baseCreditPct', 'overfundCreditPct', 'maxLoanPct']) {
      if (p[k] !== undefined && !isPct(p[k])) err(`${at}.${k}`, 'Must be between 0 and 1.');
    }
    if (p.loanAprPct !== undefined && !isApr(p.loanAprPct)) err(`${at}.loanAprPct`, 'Must be between 0 and 100.');
    if (p.premiumDay !== undefined && !isDay(p.premiumDay)) err(`${at}.premiumDay`, 'Must be a day 1 to 31.');
  });

  // Borrow plan
  if (s.borrowPlan !== null && s.borrowPlan !== undefined) {
    const b = s.borrowPlan;
    if (!isObj(b)) err('borrowPlan', 'borrowPlan must be an object or null.');
    else {
      if (!isNonNegInt(b.amountCents)) err('borrowPlan.amountCents', 'Must be whole cents, 0 or more.');
      if (b.day !== undefined && !isDay(b.day)) err('borrowPlan.day', 'Must be a day 1 to 31.');
      if (!policyIds.has(b.policyId)) err('borrowPlan.policyId', 'Must name one of the policies.');
    }
  }

  // Houses
  const houseNums = new Set();
  if (!Array.isArray(s.houses)) err('houses', 'houses must be a list.');
  else s.houses.forEach((h, i) => {
    const at = `houses[${i}]`;
    if (!isObj(h)) { err(at, 'Each House must be an object.'); return; }
    if (!Number.isInteger(h.num) || h.num < 1 || h.num > 12) err(`${at}.num`, 'Must be a House number 1 to 12.');
    else if (houseNums.has(h.num)) err(`${at}.num`, `House ${h.num} is listed twice.`);
    else houseNums.add(h.num);
    if (!isText(h.name)) err(`${at}.name`, 'House name is required.');
    if (h.card !== null && h.card !== undefined) {
      const c = h.card;
      if (!isObj(c)) err(`${at}.card`, 'card must be an object or null.');
      else {
        if (c.name !== undefined && typeof c.name !== 'string') err(`${at}.card.name`, 'Must be text.');
        if (!isNonNegInt(c.limitCents)) err(`${at}.card.limitCents`, 'Must be whole cents, 0 or more.');
        if (!isNonNegInt(c.balanceCents)) err(`${at}.card.balanceCents`, 'Must be whole cents, 0 or more.');
        if (!isApr(c.aprPct)) err(`${at}.card.aprPct`, 'Must be between 0 and 100.');
        if (!isDay(c.dueDay)) err(`${at}.card.dueDay`, 'Must be a day 1 to 31.');
      }
    }
    if (!Array.isArray(h.expenses)) err(`${at}.expenses`, 'expenses must be a list.');
    else h.expenses.forEach((e, j) => {
      const ea = `${at}.expenses[${j}]`;
      if (!isObj(e)) { err(ea, 'Each expense must be an object.'); return; }
      uniqueId(e.id, `${ea}.id`);
      if (!isText(e.name)) err(`${ea}.name`, 'Expense name is required.');
      if (!isNonNegInt(e.amountCents)) err(`${ea}.amountCents`, 'Must be whole cents, 0 or more.');
      if (!isDay(e.dueDay)) err(`${ea}.dueDay`, 'Must be a day 1 to 31.');
      if (!EXPENSE_FREQUENCIES.includes(e.frequency)) err(`${ea}.frequency`, `Must be one of ${EXPENSE_FREQUENCIES.join(', ')}.`);
      if (e.startDate !== undefined && e.startDate !== null && !isISODate(e.startDate)) err(`${ea}.startDate`, "Must be a real date 'YYYY-MM-DD'.");
    });
  });

  // Income
  if (!Array.isArray(s.income)) err('income', 'income must be a list.');
  else s.income.forEach((inc, i) => {
    const at = `income[${i}]`;
    if (!isObj(inc)) { err(at, 'Each income must be an object.'); return; }
    uniqueId(inc.id, `${at}.id`);
    if (!isText(inc.name)) err(`${at}.name`, 'Income name is required.');
    if (inc.source !== undefined && typeof inc.source !== 'string') err(`${at}.source`, 'Must be text.');
    if (!isNonNegInt(inc.amountCents)) err(`${at}.amountCents`, 'Must be whole cents, 0 or more.');
    if (!INCOME_FREQUENCIES.includes(inc.frequency)) err(`${at}.frequency`, `Must be one of ${INCOME_FREQUENCIES.join(', ')}.`);
    if (!isDay(inc.day)) err(`${at}.day`, 'Must be a day 1 to 31.');
    if (inc.startDate !== undefined && inc.startDate !== null && !isISODate(inc.startDate)) err(`${at}.startDate`, "Must be a real date 'YYYY-MM-DD'.");
    const l = inc.landsIn;
    const hm = typeof l === 'string' ? /^house:(\d+)$/.exec(l) : null;
    if (l !== 'account' && l !== 'extra' && !hm) err(`${at}.landsIn`, "Must be 'account', 'extra' or 'house:<num>'.");
    else if (hm && !houseNums.has(Number(hm[1]))) err(`${at}.landsIn`, `House ${hm[1]} is not in the plan.`);
  });

  // Trading
  if (!isObj(s.trading)) err('trading', 'trading is required.');
  else {
    const t = s.trading;
    if (t.mode !== 'target' && t.mode !== 'manual') err('trading.mode', "Must be 'target' or 'manual'.");
    if (t.targetPct !== undefined && !(typeof t.targetPct === 'number' && Number.isFinite(t.targetPct) && t.targetPct >= 0)) {
      err('trading.targetPct', 'Must be a number, 0 or more.');
    }
    if (t.manual !== undefined && t.manual !== null) {
      if (!isObj(t.manual)) err('trading.manual', 'Must be an object of date → cents.');
      else for (const [k, v] of Object.entries(t.manual)) {
        if (!isISODate(k)) err(`trading.manual.${k}`, "Key must be a real date 'YYYY-MM-DD'.");
        if (!isNonNegInt(v)) err(`trading.manual.${k}`, 'Must be whole cents, 0 or more.');
      }
    }
  }

  if (s.loanPaydownPct !== undefined && !isPct(s.loanPaydownPct)) err('loanPaydownPct', 'Must be between 0 and 1.');

  // Extra destinations
  if (!Array.isArray(s.extra)) err('extra', 'extra must be a list.');
  else {
    const names = new Set();
    let total = 0;
    s.extra.forEach((x, i) => {
      const at = `extra[${i}]`;
      if (!isObj(x)) { err(at, 'Each destination must be an object.'); return; }
      uniqueId(x.id, `${at}.id`);
      if (!isText(x.name)) err(`${at}.name`, 'Destination name is required.');
      else if (names.has(x.name)) err(`${at}.name`, `"${x.name}" is listed twice.`);
      else names.add(x.name);
      if (!isPct(x.pct)) err(`${at}.pct`, 'Must be between 0 and 1.');
      else total += x.pct;
    });
    if (total > 1 + EPS) err('extra', 'The destination shares add up to more than 100%.');
  }

  // Goals
  if (s.goals !== undefined && s.goals !== null) {
    if (!isObj(s.goals)) err('goals', 'goals must be an object.');
    else {
      for (const k of ['monthlyPassiveIncomeCents', 'investmentsCents']) {
        if (s.goals[k] !== undefined && !isNonNegInt(s.goals[k])) err(`goals.${k}`, 'Must be whole cents, 0 or more.');
      }
      const d = s.goals.debtFreeBy;
      if (d !== undefined && d !== null && d !== '' && !isISODate(d)) err('goals.debtFreeBy', "Must be a real date 'YYYY-MM-DD'.");
    }
  }
}

// ---------------------------------------------------------------------------
// availableToBorrow
// ---------------------------------------------------------------------------

// Step 3 (Borrow): what the policy lets you borrow right now.
export function availableToBorrow(policy) {
  if (!policy) return 0;
  const cv = posCents(policy.cashValueCents);
  const maxPct = num(policy.maxLoanPct, 0.9);
  return Math.max(0, Math.floor(cv * maxPct + EPS) - posCents(policy.loanBalanceCents));
}

// ---------------------------------------------------------------------------
// monthlyNumbers
// ---------------------------------------------------------------------------

export function monthlyNumbers(state) {
  const s = clone(state || {});
  const byHouse = {};
  let expensesCents = 0;
  let cardChargedCents = 0;
  let cardInterestIfCarriedCents = 0;

  for (const h of housesOf(s)) {
    let houseTotal = 0;
    for (const e of expensesOf(h)) houseTotal += monthlyAmount(e.amountCents, e.frequency);
    byHouse[h.num] = houseTotal;
    expensesCents += houseTotal;
    if (h.card) {
      // "Monthly card-charged expenses" = expenses of Houses that have a card
      // (the card limit is ignored here; simulate handles a full card).
      cardChargedCents += houseTotal;
      // Interest if the card's current balance plus one month of its charges
      // were carried for a month.
      const carried = posCents(h.card.balanceCents) + houseTotal;
      cardInterestIfCarriedCents += Math.round((carried * num(h.card.aprPct, 0)) / 1200);
    }
  }

  let incomeCents = 0;
  for (const inc of incomeOf(s)) incomeCents += monthlyAmount(inc.amountCents, inc.frequency);

  let premiumsCents = 0;
  let overfundCents = 0;
  let loanInterestCents = 0;
  for (const p of policiesOf(s)) {
    premiumsCents += posCents(p.monthlyPremiumCents);
    overfundCents += posCents(p.monthlyOverfundCents);
    loanInterestCents += Math.round((posCents(p.loanBalanceCents) * num(p.loanAprPct, 5)) / 1200);
  }

  // What profits must make each day so the cards are paid and the loan
  // doesn't grow.
  const dailyTradingTargetCents = Math.ceil((cardChargedCents + loanInterestCents) / AVG_DAYS_PER_MONTH - EPS);

  // Expected trading profits per month: target mode = targetPct × target;
  // manual mode = the average of the days she entered (0 if none).
  const t = s.trading || {};
  let monthlyProfitsCents;
  if (t.mode === 'manual') {
    const vals = Object.values(t.manual || {}).map(posCents);
    monthlyProfitsCents = vals.length
      ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * AVG_DAYS_PER_MONTH)
      : 0;
  } else {
    monthlyProfitsCents = Math.round(dailyTradingTargetCents * num(t.targetPct, 1) * AVG_DAYS_PER_MONTH);
  }

  const hourlyInCents = Math.round((incomeCents + monthlyProfitsCents) / HOURS_PER_MONTH);
  const hourlyBurnCents = Math.round(
    (expensesCents + loanInterestCents + premiumsCents + overfundCents) / HOURS_PER_MONTH,
  );

  return {
    expensesCents,
    byHouse,
    incomeCents,
    premiumsCents,
    overfundCents,
    loanInterestCents,
    cardInterestIfCarriedCents,
    dailyTradingTargetCents,
    hourlyInCents,
    hourlyBurnCents,
    // Extras (not in the plan's list, handy for the UI):
    cardChargedCents,
    monthlyProfitsCents,
  };
}

// ---------------------------------------------------------------------------
// whereYouAre (step 1)
// ---------------------------------------------------------------------------

export function whereYouAre(state) {
  const s = clone(state || {});
  const mn = monthlyNumbers(s);
  const policies = policiesOf(s);
  const cashCents = intCents(s.account && s.account.balanceCents);
  const cashValueCents = policies.reduce((a, p) => a + posCents(p.cashValueCents), 0);
  const loanCents = policies.reduce((a, p) => a + posCents(p.loanBalanceCents), 0);
  const availableToBorrowCents = policies.reduce((a, p) => a + availableToBorrow(p), 0);
  let cardBalancesCents = 0;
  let cardLimitsCents = 0;
  for (const h of housesOf(s)) {
    if (!h.card) continue;
    cardBalancesCents += posCents(h.card.balanceCents);
    cardLimitsCents += posCents(h.card.limitCents);
  }
  const goals = s.goals && typeof s.goals === 'object' ? s.goals : {};
  const currentInvestmentsCents = 0; // nothing has moved up yet at the start
  return {
    cashCents,
    cashValueCents,
    loanCents,
    availableToBorrowCents,
    cardBalancesCents,
    cardLimitsCents,
    monthlyExpensesCents: mn.expensesCents,
    monthlyIncomeCents: mn.incomeCents,
    // Positive = short each month. Overfund is left out on purpose: it is
    // optional extra savings, not a bill.
    monthlyGapCents: mn.expensesCents + mn.loanInterestCents + mn.premiumsCents - mn.incomeCents,
    goals,
    goalGaps: {
      monthlyPassiveIncomeCents: posCents(goals.monthlyPassiveIncomeCents) - mn.monthlyProfitsCents,
      investmentsCents: posCents(goals.investmentsCents) - currentInvestmentsCents,
    },
    netWorthCents: cashCents + cashValueCents - loanCents - cardBalancesCents,
  };
}

// ---------------------------------------------------------------------------
// simulate
// ---------------------------------------------------------------------------

// opts.days (default 30); opts.profitPct overrides trading.targetPct in
// target mode and scales the entered days in manual mode; opts.reserveDays
// (default 7, the plan's window) is how far ahead step 7 looks for card
// balances coming due before it moves profits up.
export function simulate(state, { days = 30, profitPct, reserveDays = 31 } = {}) {
  const s = clone(state || {});
  const start = isISODate(s.startDate) ? s.startDate : todayUTC();
  const nDays = Math.max(0, Math.floor(num(days, 30)));
  const lookAhead = Math.max(0, Math.floor(num(reserveDays, 7)));
  const override = Number.isFinite(profitPct) ? Math.max(0, profitPct) : null;

  const dailyTarget = monthlyNumbers(s).dailyTradingTargetCents;
  const trading = s.trading || { mode: 'target', targetPct: 1, manual: {} };
  const acctName = (s.account && s.account.name) || 'Family account';
  const loanPaydownPct = Math.min(1, Math.max(0, num(s.loanPaydownPct, 0)));

  let account = intCents(s.account && s.account.balanceCents);
  let pool = 0; // trading profits waiting to pay cards or move up

  const policies = policiesOf(s).map((p) => ({
    id: p.id,
    name: policyLabel(p),
    premium: posCents(p.monthlyPremiumCents),
    overfund: posCents(p.monthlyOverfundCents),
    baseCreditPct: num(p.baseCreditPct, 0.6),
    overfundCreditPct: num(p.overfundCreditPct, 0.9),
    maxLoanPct: num(p.maxLoanPct, 0.9),
    apr: num(p.loanAprPct, 5),
    premiumDay: num(p.premiumDay, 1),
    cashValueCents: posCents(p.cashValueCents),
    loanBalanceCents: posCents(p.loanBalanceCents),
    carry: 0, // fraction of a cent of interest not yet posted
  }));
  const bp = s.borrowPlan && typeof s.borrowPlan === 'object' ? s.borrowPlan : null;
  const bpPolicy = bp ? policies.find((p) => p.id === bp.policyId) : null;
  // Step 7 repays the borrowPlan policy first, then the rest in list order.
  const paydownOrder = bpPolicy ? [bpPolicy, ...policies.filter((p) => p !== bpPolicy)] : policies;

  const houses = housesOf(s);
  const cards = new Map(); // num -> card state
  for (const h of houses) {
    if (!h.card) continue;
    cards.set(h.num, {
      label: houseLabel(h),
      limit: posCents(h.card.limitCents),
      apr: num(h.card.aprPct, 0),
      dueDay: num(h.card.dueDay, 1),
      balance: posCents(h.card.balanceCents),
      carried: 0, // unpaid after a due date; this part accrues interest
      carry: 0,
    });
  }

  const extras = extraOf(s).map((x) => ({ name: x.name, pct: Math.max(0, num(x.pct, 0)) }));
  const investedByDest = {};
  const movedUpCents = {};
  for (const x of extras) { investedByDest[x.name] = 0; movedUpCents[x.name] = 0; }

  const totals = {
    premiumsPaidCents: 0, overfundPaidCents: 0, borrowedCents: 0,
    expensesChargedCents: 0, expensesPaidFromAccountCents: 0, profitsCents: 0,
    cardPaymentsCents: 0, cardInterestCents: 0, loanInterestCents: 0, loanRepaidCents: 0,
    movedUpCents, incomeCents: 0,
  };
  const shortfalls = [];
  const out = [];

  const totalLoan = () => policies.reduce((a, p) => a + p.loanBalanceCents, 0);
  const totalCV = () => policies.reduce((a, p) => a + p.cashValueCents, 0);
  const cardBalances = () => {
    const o = {};
    for (const [n, c] of cards) o[n] = c.balance;
    return o;
  };

  for (let i = 0; i < nDays; i++) {
    const date = addDays(start, i);
    const events = [];
    const ev = (step, kind, label, amountCents, extra = {}) =>
      events.push({ step, kind, label, amountCents, ...extra });

    // Pay from the account; it may go below zero, and the part it couldn't
    // cover is recorded as an 'account' shortfall.
    const payFromAccount = (amount) => {
      const covered = Math.min(Math.max(account, 0), amount);
      if (amount - covered > 0) shortfalls.push({ date, kind: 'account', amountCents: amount - covered });
      account -= amount;
    };

    // (2) Fund the policy: on premiumDay pay premium + overfund from the
    // account; cash value grows by premium×baseCreditPct + overfund×overfundCreditPct.
    for (const p of policies) {
      if (!isDayOfMonth(date, p.premiumDay)) continue;
      if (p.premium > 0) {
        payFromAccount(p.premium);
        totals.premiumsPaidCents += p.premium;
        ev(2, 'premium', `Paid the ${fmt(p.premium)} premium on ${p.name}`, p.premium, { from: acctName, to: p.name });
      }
      if (p.overfund > 0) {
        payFromAccount(p.overfund);
        totals.overfundPaidCents += p.overfund;
        ev(2, 'overfund', `Paid ${fmt(p.overfund)} extra (overfund) into ${p.name}`, p.overfund, { from: acctName, to: p.name });
      }
      const grow = Math.round(p.premium * p.baseCreditPct) + Math.round(p.overfund * p.overfundCreditPct);
      if (grow > 0) {
        p.cashValueCents += grow;
        ev(2, 'cash-value', `Cash value in ${p.name} grew ${fmt(grow)}`, grow, { to: p.name });
      }
    }

    // (3) Borrow: on borrowPlan.day borrow min(amount, available), then
    // (4) Fill the account: the borrowed lump sum lands in the account.
    if (bp && bpPolicy && posCents(bp.amountCents) > 0 && isDayOfMonth(date, num(bp.day, 1))) {
      const want = posCents(bp.amountCents);
      const x = Math.min(want, availableToBorrow(bpPolicy));
      if (x > 0) {
        bpPolicy.loanBalanceCents += x;
        account += x;
        totals.borrowedCents += x;
        ev(3, 'borrow', `Borrowed ${fmt(x)} against ${bpPolicy.name}${x < want ? ' (all the policy allows right now)' : ''}`, x, { from: bpPolicy.name, to: acctName });
        ev(4, 'fill', `${fmt(x)} landed in the ${acctName}`, x, { from: bpPolicy.name, to: acctName });
      } else {
        ev(3, 'borrow-skipped', `Nothing to borrow from ${bpPolicy.name} yet. It needs more cash value`, 0, { from: bpPolicy.name });
      }
    }

    // Income landing today goes where it's marked (landsIn).
    for (const inc of incomeOf(s)) {
      if (!isDueOn(inc, 'day', date, start)) continue;
      const amt = posCents(inc.amountCents);
      if (amt === 0) continue;
      totals.incomeCents += amt;
      const what = `${inc.name || 'Income'}${inc.source ? ` from ${inc.source}` : ''}`;
      const l = inc.landsIn || 'account';
      const hm = typeof l === 'string' ? /^house:(\d+)$/.exec(l) : null;
      if (l === 'extra') {
        pool += amt;
        ev(7, 'income-extra', `${what} (${fmt(amt)}) joined the profits, ready to move up`, amt, { to: 'profits' });
        continue;
      }
      let rest = amt;
      if (hm) {
        const n = Number(hm[1]);
        const c = cards.get(n);
        if (c && c.balance > 0) {
          const pay = Math.min(c.balance, rest);
          c.balance -= pay;
          c.carried = Math.min(c.carried, c.balance);
          rest -= pay;
          totals.cardPaymentsCents += pay;
          ev(4, 'income-card', `${what} paid ${fmt(pay)} on the ${c.label} card`, pay, { house: n, to: `${c.label} card` });
        }
      }
      if (rest > 0) {
        account += rest;
        ev(4, 'income', `${what} (${fmt(rest)}) landed in the ${acctName}`, rest, { to: acctName });
      }
    }

    // (5) Houses pay by card: each expense due today goes on its House card
    // if there's room (balance + amount ≤ limit), else it's paid from the account.
    for (const h of houses) {
      for (const e of expensesOf(h)) {
        if (!isDueOn(e, 'dueDay', date, start)) continue;
        const amt = posCents(e.amountCents);
        if (amt === 0) continue;
        const c = cards.get(h.num);
        const name = e.name || 'A bill';
        if (c && c.balance + amt <= c.limit) {
          c.balance += amt;
          totals.expensesChargedCents += amt;
          ev(5, 'charge', `${name} charged to the ${c.label} card`, amt, { house: h.num, to: `${c.label} card` });
        } else {
          payFromAccount(amt);
          totals.expensesPaidFromAccountCents += amt;
          const why = c ? `the ${c.label} card was full` : `no ${houseLabel(h)} card yet`;
          ev(5, 'paid-from-account', `${name} paid from the ${acctName} (${why})`, amt, { house: h.num, from: acctName });
        }
      }
    }

    // (6) Profits pay the cards: today's profits join the pool; on a card's
    // dueDay its balance is paid from the pool first, then the account.
    let profit;
    if (trading.mode === 'manual') {
      const raw = posCents(trading.manual && trading.manual[date]);
      profit = override === null ? raw : Math.round(raw * override);
    } else {
      profit = Math.round(dailyTarget * (override === null ? Math.max(0, num(trading.targetPct, 1)) : override));
    }
    profit = Math.max(0, profit);
    if (profit > 0) {
      pool += profit;
      totals.profitsCents += profit;
      ev(6, 'profit', `Trading made ${fmt(profit)} today (practice)`, profit, { to: 'profits' });
    }

    for (const [n, c] of cards) {
      if (!isDayOfMonth(date, c.dueDay) || c.balance <= 0) continue;
      const owed = c.balance;
      const fromPool = Math.min(pool, c.balance);
      if (fromPool > 0) {
        pool -= fromPool;
        c.balance -= fromPool;
        totals.cardPaymentsCents += fromPool;
        const label = fromPool === owed
          ? `Trading profits paid the ${c.label} card`
          : `Trading profits paid ${fmt(fromPool)} on the ${c.label} card`;
        ev(6, 'card-payment', label, fromPool, { house: n, from: 'profits', to: `${c.label} card` });
      }
      // The account pays only what it actually has; it never goes negative
      // to pay a card.
      const fromAcct = Math.min(c.balance, Math.max(0, account));
      if (fromAcct > 0) {
        account -= fromAcct;
        c.balance -= fromAcct;
        totals.cardPaymentsCents += fromAcct;
        ev(6, 'card-payment', `The ${acctName} paid ${fmt(fromAcct)} on the ${c.label} card`, fromAcct, { house: n, from: acctName, to: `${c.label} card` });
      }
      c.carried = c.balance;
      if (c.balance > 0) {
        shortfalls.push({ date, kind: 'card', amountCents: c.balance });
        ev(6, 'carried', `${fmt(c.balance)} stays on the ${c.label} card and starts costing interest`, c.balance, { house: n });
      } else {
        c.carry = 0;
      }
    }

    // (7) Extra moves up: profits beyond what cards due in the next 7 days
    // need move up. First loanPaydownPct repays the policy loan, then each
    // destination gets its pct of the rest; the remainder stays in the account.
    let reserve = 0;
    for (const [, c] of cards) {
      if (c.balance <= 0) continue;
      for (let k = 1; k <= lookAhead; k++) {
        if (isDayOfMonth(addDays(date, k), c.dueDay)) { reserve += c.balance; break; }
      }
    }
    const movable = Math.max(0, pool - reserve);
    if (movable > 0) {
      pool -= movable;
      let paydown = Math.min(Math.round(movable * loanPaydownPct), totalLoan());
      const rest = movable - paydown;
      for (const p of paydownOrder) {
        if (paydown <= 0) break;
        const x = Math.min(paydown, p.loanBalanceCents);
        if (x <= 0) continue;
        p.loanBalanceCents -= x;
        paydown -= x;
        totals.loanRepaidCents += x;
        ev(7, 'loan-paydown', `Repaid ${fmt(x)} of the policy loan on ${p.name}`, x, { from: 'profits', to: p.name });
      }
      // Shares round down to whole cents. When the shares add up to 100%,
      // the last destination with a share also gets the leftover rounding
      // cents, so nothing dribbles back into the account.
      const shares = extras.map((x) => Math.floor(rest * x.pct + EPS));
      const pctTotal = extras.reduce((a, x) => a + x.pct, 0);
      let lastIdx = -1;
      extras.forEach((x, idx) => { if (x.pct > 0) lastIdx = idx; });
      if (pctTotal >= 1 - EPS && lastIdx >= 0) {
        shares[lastIdx] += rest - shares.reduce((a, b) => a + b, 0);
      }
      let used = 0;
      for (let xi = 0; xi < extras.length; xi++) {
        const x = extras[xi];
        const amt = shares[xi];
        if (amt <= 0) continue;
        used += amt;
        investedByDest[x.name] += amt;
        movedUpCents[x.name] += amt;
        ev(7, 'move-up', `Moved ${fmt(amt)} up to ${x.name}`, amt, { from: 'profits', to: x.name });
      }
      const remainder = rest - used;
      if (remainder > 0) {
        account += remainder;
        ev(7, 'to-account', `${fmt(remainder)} of the extra stayed in the ${acctName}`, remainder, { from: 'profits', to: acctName });
      }
    }

    // End of day: the policy loan accrues interest at loanAprPct/365 ...
    for (const p of policies) {
      if (p.loanBalanceCents <= 0) continue;
      p.carry += (p.loanBalanceCents * p.apr) / 36500;
      const posted = Math.floor(p.carry + EPS);
      if (posted > 0) {
        p.carry -= posted;
        p.loanBalanceCents += posted;
        totals.loanInterestCents += posted;
        ev(3, 'loan-interest', `The policy loan on ${p.name} grew ${fmt(posted)} in interest`, posted, { to: p.name });
      }
    }
    // ... and any unpaid card balance accrues interest at aprPct/365.
    for (const [n, c] of cards) {
      if (c.carried <= 0) continue;
      c.carry += (c.carried * c.apr) / 36500;
      const posted = Math.floor(c.carry + EPS);
      if (posted > 0) {
        c.carry -= posted;
        c.balance += posted;
        c.carried += posted;
        totals.cardInterestCents += posted;
        ev(6, 'card-interest', `The ${c.label} card charged ${fmt(posted)} in interest`, posted, { house: n });
      }
    }

    out.push({
      date,
      events,
      account,
      cards: cardBalances(),
      loan: totalLoan(),
      cashValue: totalCV(),
      investedByDest: { ...investedByDest },
      profitsPool: pool,
    });
  }

  return {
    days: out,
    totals,
    end: {
      accountCents: account,
      cardBalancesCents: sumValues(cardBalances()),
      loanCents: totalLoan(),
      cashValueCents: totalCV(),
      profitsPoolCents: pool,
    },
    shortfalls,
  };
}

// ---------------------------------------------------------------------------
// scenarios
// ---------------------------------------------------------------------------

// What happens to the cards and the policy loan when profits fall short.
export function scenarios(state, pcts = [1, 0.5, 0], days = 30) {
  return pcts.map((profitPct) => {
    const r = simulate(state, { days, profitPct });
    return {
      profitPct,
      cardBalanceEndCents: r.end.cardBalancesCents,
      cardInterestCents: r.totals.cardInterestCents,
      loanEndCents: r.end.loanCents,
      loanInterestCents: r.totals.loanInterestCents,
      accountEndCents: r.end.accountCents,
      movedUpCents: sumValues(r.totals.movedUpCents),
    };
  });
}

// ---------------------------------------------------------------------------
// hourly
// ---------------------------------------------------------------------------

// Money coming in vs burning, per hour. todaySoFar = per-hour × hours elapsed
// today in local time.
export function hourly(state, at = new Date()) {
  const mn = monthlyNumbers(state);
  const d = at instanceof Date ? at : new Date(at);
  const hours = Number.isFinite(d.getTime())
    ? d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600 + d.getMilliseconds() / 3600000
    : 0;
  const inPer = mn.hourlyInCents;
  const burnPer = mn.hourlyBurnCents;
  return {
    inPerHourCents: inPer,
    burnPerHourCents: burnPer,
    netPerHourCents: inPer - burnPer,
    todaySoFar: { inCents: Math.round(inPer * hours), burnCents: Math.round(burnPer * hours) },
  };
}
