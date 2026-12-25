// Tests for the makeCENTS money cycle engine (practice numbers only).
// Run: node --test tests/
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultState, validate, availableToBorrow, monthlyNumbers, whereYouAre,
  simulate, scenarios, hourly, STEP_NAMES, HOUSE_NAMES,
} from '../lib/cycle.js';

// Seeded PRNG (mulberry32) so the property tests are repeatable.
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const policy = (over = {}) => ({
  id: 'p1', name: 'Whole Life A', carrier: 'Practice Mutual',
  monthlyPremiumCents: 0, monthlyOverfundCents: 0,
  baseCreditPct: 0.6, overfundCreditPct: 0.9,
  cashValueCents: 0, loanBalanceCents: 0, loanAprPct: 5, maxLoanPct: 0.9, premiumDay: 1,
  ...over,
});

const card = (over = {}) => ({ name: 'Card', limitCents: 500000, balanceCents: 0, aprPct: 24, dueDay: 25, ...over });
const exp = (id, name, amountCents, dueDay, frequency = 'monthly', extra = {}) =>
  ({ id, name, amountCents, dueDay, frequency, ...extra });

// A clean practice state starting Jan 1 2027 with no target profits.
function base(start = '2027-01-01') {
  const s = defaultState(start);
  s.trading = { mode: 'manual', targetPct: 1, manual: {} };
  return s;
}
const house = (s, num) => s.houses.find((h) => h.num === num);
const allEvents = (r) => r.days.flatMap((d) => d.events);
const sumKind = (events, kind, pred = () => true) =>
  events.filter((e) => e.kind === kind && pred(e)).reduce((a, e) => a + e.amountCents, 0);

describe('defaultState and constants', () => {
  test('12 Houses, no cards or expenses, Investments 70 / Reserve 30, and it validates', () => {
    const s = defaultState('2026-12-26');
    assert.equal(s.startDate, '2026-12-26');
    assert.equal(s.practice, true);
    assert.equal(s.houses.length, 12);
    assert.deepEqual(s.houses.map((h) => h.name), HOUSE_NAMES);
    assert.equal(s.houses[3].name, 'Real Estate');
    assert.ok(s.houses.every((h) => h.card === null && h.expenses.length === 0));
    assert.deepEqual(s.extra.map((x) => [x.name, x.pct]), [['Investments', 0.7], ['Reserve', 0.3]]);
    assert.deepEqual(validate(s), { ok: true, errors: [] });
    assert.equal(STEP_NAMES[5], 'Houses pay by card');
    assert.equal(STEP_NAMES[7], 'Extra moves up');
  });
});

describe('monthlyNumbers', () => {
  test('monthly normalization: weekly ×52/12, yearly /12, once → 0, biweekly ×26/12', () => {
    const s = base();
    house(s, 4).expenses.push(exp('rent', 'Rent', 200000, 1));
    house(s, 3).expenses.push(exp('phone', 'Phone', 12000, 5, 'weekly'));       // 52000
    house(s, 8).expenses.push(exp('ins', 'Insurance', 120000, 10, 'yearly'));   // 10000
    house(s, 12).expenses.push(exp('trip', 'Trip', 99999, 10, 'once'));         // 0
    s.income.push({ id: 'pay', name: 'Paycheck', source: 'Employer', amountCents: 150000, frequency: 'biweekly', day: 1, landsIn: 'account' });
    s.income.push({ id: 'side', name: 'Side gig', source: 'Etsy', amountCents: 10000, frequency: 'weekly', day: 1, landsIn: 'account' });
    const m = monthlyNumbers(s);
    assert.equal(m.byHouse[4], 200000);
    assert.equal(m.byHouse[3], 52000);
    assert.equal(m.byHouse[8], 10000);
    assert.equal(m.byHouse[12], 0);
    assert.equal(m.expensesCents, 262000);
    assert.equal(m.incomeCents, 325000 + 43333); // 150000×26/12 + 10000×52/12 (rounded)
  });

  test('premiums, loan interest, daily trading target and hourly in/burn', () => {
    const s = base();
    s.trading = { mode: 'target', targetPct: 1, manual: {} };
    s.policies.push(policy({ monthlyPremiumCents: 50000, monthlyOverfundCents: 25000, loanBalanceCents: 1200000, loanAprPct: 5 }));
    house(s, 3).card = card();
    house(s, 3).expenses.push(exp('phone', 'Phone', 30000, 5));
    house(s, 4).expenses.push(exp('rent', 'Rent', 100000, 1)); // no card: not card-charged
    s.income.push({ id: 'pay', name: 'Paycheck', amountCents: 200000, frequency: 'monthly', day: 1, landsIn: 'account' });
    const m = monthlyNumbers(s);
    assert.equal(m.premiumsCents, 50000);
    assert.equal(m.overfundCents, 25000);
    assert.equal(m.loanInterestCents, 5000); // 1,200,000 × 5% / 12
    assert.equal(m.dailyTradingTargetCents, Math.ceil((30000 + 5000) / 30.4375));
    assert.equal(m.cardInterestIfCarriedCents, Math.round((30000 * 24) / 1200));
    const monthlyProfits = Math.round(m.dailyTradingTargetCents * 30.4375);
    assert.equal(m.hourlyInCents, Math.round((200000 + monthlyProfits) / 730));
    assert.equal(m.hourlyBurnCents, Math.round((130000 + 5000 + 50000 + 25000) / 730));
  });
});

describe('availableToBorrow', () => {
  test('floor(cashValue × maxLoanPct) − loan, never below 0', () => {
    assert.equal(availableToBorrow(policy({ cashValueCents: 100000, maxLoanPct: 0.9, loanBalanceCents: 50000 })), 40000);
    assert.equal(availableToBorrow(policy({ cashValueCents: 100001, maxLoanPct: 0.9 })), 90000);
    assert.equal(availableToBorrow(policy({ cashValueCents: 100000, maxLoanPct: 0.9, loanBalanceCents: 95000 })), 0);
    assert.equal(availableToBorrow(null), 0);
  });
});

describe('simulate: steps 2-4', () => {
  test('borrowing is capped at what is available, and lands in the account', () => {
    const s = base();
    s.policies.push(policy({ cashValueCents: 100000, loanBalanceCents: 50000, premiumDay: 15 }));
    s.borrowPlan = { policyId: 'p1', amountCents: 100000, day: 1 };
    const r = simulate(s, { days: 1 });
    assert.equal(r.totals.borrowedCents, 40000);
    assert.equal(r.end.accountCents, 40000);
    assert.equal(r.days[0].loan, 90000 + 12); // + one day of loan interest (90,000 × 5% / 365 = 12.3)
    const b = r.days[0].events.find((e) => e.kind === 'borrow');
    assert.equal(b.step, 3);
    assert.match(b.label, /Borrowed \$400 against Whole Life A/);
    assert.ok(r.days[0].events.some((e) => e.kind === 'fill' && e.step === 4));
  });

  test('nothing left to borrow is reported, not borrowed', () => {
    const s = base();
    s.policies.push(policy({ cashValueCents: 0, premiumDay: 15 }));
    s.borrowPlan = { policyId: 'p1', amountCents: 100000, day: 1 };
    const r = simulate(s, { days: 1 });
    assert.equal(r.totals.borrowedCents, 0);
    assert.ok(r.days[0].events.some((e) => e.kind === 'borrow-skipped' && e.amountCents === 0));
  });

  test('premium raises cash value by the credit pcts and comes out of the account', () => {
    const s = base();
    s.account.balanceCents = 100000;
    s.policies.push(policy({ monthlyPremiumCents: 10000, monthlyOverfundCents: 5000, cashValueCents: 1000, premiumDay: 1 }));
    const r = simulate(s, { days: 1 });
    assert.equal(r.end.cashValueCents, 1000 + 6000 + 4500);
    assert.equal(r.end.accountCents, 100000 - 15000);
    assert.equal(r.totals.premiumsPaidCents, 10000);
    assert.equal(r.totals.overfundPaidCents, 5000);
    assert.deepEqual(r.days[0].events.filter((e) => e.step === 2).map((e) => e.kind), ['premium', 'overfund', 'cash-value']);
  });

  test('premium day 31 lands on the last day of February', () => {
    const s = base('2027-02-01');
    s.account.balanceCents = 100000;
    s.policies.push(policy({ monthlyPremiumCents: 10000, premiumDay: 31 }));
    const r = simulate(s, { days: 28 });
    const paid = r.days.filter((d) => d.events.some((e) => e.kind === 'premium')).map((d) => d.date);
    assert.deepEqual(paid, ['2027-02-28']);
  });
});

describe('simulate: step 5 Houses pay by card', () => {
  test('expense goes to the House card; no card or over the limit → account', () => {
    const s = base();
    s.account.balanceCents = 1000000;
    house(s, 4).card = card({ limitCents: 250000, dueDay: 25 });
    house(s, 4).expenses.push(exp('rent', 'Rent', 200000, 1));
    house(s, 4).expenses.push(exp('repair', 'Repair', 60000, 1)); // 200000 + 60000 > 250000
    house(s, 3).expenses.push(exp('phone', 'Phone', 9000, 1));    // Telecom has no card
    const r = simulate(s, { days: 1 });
    const ev = r.days[0].events;
    const rent = ev.find((e) => e.label.startsWith('Rent'));
    assert.equal(rent.kind, 'charge');
    assert.equal(rent.label, 'Rent charged to the Real Estate card');
    assert.equal(rent.house, 4);
    const repair = ev.find((e) => e.label.startsWith('Repair'));
    assert.equal(repair.kind, 'paid-from-account');
    assert.match(repair.label, /card was full/);
    const phone = ev.find((e) => e.label.startsWith('Phone'));
    assert.equal(phone.kind, 'paid-from-account');
    assert.match(phone.label, /no Telecom card yet/);
    assert.equal(r.days[0].cards[4], 200000);
    assert.equal(r.end.accountCents, 1000000 - 69000);
    assert.equal(r.totals.expensesChargedCents, 200000);
    assert.equal(r.totals.expensesPaidFromAccountCents, 69000);
  });

  test('a short account records an account shortfall and goes negative', () => {
    const s = base();
    s.account.balanceCents = 5000;
    house(s, 3).expenses.push(exp('phone', 'Phone', 9000, 1));
    const r = simulate(s, { days: 1 });
    assert.equal(r.end.accountCents, -4000);
    assert.deepEqual(r.shortfalls, [{ date: '2027-01-01', kind: 'account', amountCents: 4000 }]);
  });

  test('weekly, yearly and once expenses fall on their dates', () => {
    const s = base();
    s.account.balanceCents = 10000000;
    house(s, 5).expenses.push(exp('groceries', 'Groceries', 10000, 3, 'weekly'));
    house(s, 8).expenses.push(exp('ins', 'Insurance', 50000, 20, 'yearly', { startDate: '2027-01-20' }));
    house(s, 12).expenses.push(exp('trip', 'Trip', 70000, 15, 'once'));
    const r = simulate(s, { days: 31 });
    const datesOf = (prefix) => r.days.filter((d) => d.events.some((e) => e.label.startsWith(prefix))).map((d) => d.date);
    assert.deepEqual(datesOf('Groceries'), ['2027-01-03', '2027-01-10', '2027-01-17', '2027-01-24', '2027-01-31']);
    assert.deepEqual(datesOf('Insurance'), ['2027-01-20']);
    assert.deepEqual(datesOf('Trip'), ['2027-01-15']);
  });
});

describe('simulate: step 6 Profits pay the cards', () => {
  test('card is paid on its dueDay from profits first, then the account', () => {
    const s = base();
    s.account.balanceCents = 100000;
    house(s, 3).card = card({ dueDay: 5 });
    house(s, 3).expenses.push(exp('phone', 'Phone', 30000, 1));
    s.trading.manual = { '2027-01-05': 20000 };
    const r = simulate(s, { days: 5 });
    const day5 = r.days[4].events.filter((e) => e.kind === 'card-payment');
    assert.equal(day5.length, 2);
    assert.equal(day5[0].from, 'profits');
    assert.equal(day5[0].amountCents, 20000);
    assert.equal(day5[0].label, 'Trading profits paid $200 on the Telecom card');
    assert.equal(day5[1].from, 'Family account');
    assert.equal(day5[1].amountCents, 10000);
    assert.equal(r.days[4].cards[3], 0);
    assert.equal(r.end.accountCents, 90000);
    assert.equal(r.totals.cardPaymentsCents, 30000);
    assert.equal(r.shortfalls.length, 0);
  });

  test('profits that cover the whole card say so plainly', () => {
    const s = base();
    house(s, 3).card = card({ dueDay: 2 });
    house(s, 3).expenses.push(exp('phone', 'Phone', 5000, 1));
    s.trading.manual = { '2027-01-02': 9000 };
    const r = simulate(s, { days: 2 });
    assert.ok(r.days[1].events.some((e) => e.label === 'Trading profits paid the Telecom card'));
  });

  test('unpaid balance stays on the card and accrues daily interest', () => {
    const s = base();
    house(s, 3).card = card({ dueDay: 1, aprPct: 36.5, balanceCents: 100000 });
    const r = simulate(s, { days: 11 });
    assert.deepEqual(r.shortfalls, [{ date: '2027-01-01', kind: 'card', amountCents: 100000 }]);
    // 36.5% / 365 = 0.1% a day, compounding: 100000 × (1.001^11 − 1) ≈ 1105.5
    assert.ok(r.totals.cardInterestCents >= 1104 && r.totals.cardInterestCents <= 1106, String(r.totals.cardInterestCents));
    assert.equal(r.days[0].events.find((e) => e.kind === 'card-interest').amountCents, 100);
    assert.equal(r.end.cardBalancesCents, 100000 + r.totals.cardInterestCents);
    assert.equal(sumKind(allEvents(r), 'card-interest'), r.totals.cardInterestCents);
  });

  test('a balance that is not yet due accrues no interest', () => {
    const s = base();
    house(s, 3).card = card({ dueDay: 25, balanceCents: 100000 });
    const r = simulate(s, { days: 20 });
    assert.equal(r.totals.cardInterestCents, 0);
  });

  test('policy loan accrues daily interest at loanAprPct/365', () => {
    const s = base();
    s.policies.push(policy({ loanBalanceCents: 365000, loanAprPct: 5, cashValueCents: 1000000, premiumDay: 28 }));
    const r = simulate(s, { days: 10 });
    // 365,000 × 5% / 365 = 50 a day, plus a little compounding.
    assert.ok(r.totals.loanInterestCents >= 500 && r.totals.loanInterestCents <= 502, String(r.totals.loanInterestCents));
    assert.equal(r.end.loanCents, 365000 + r.totals.loanInterestCents);
  });
});

describe('simulate: step 7 Extra moves up', () => {
  test('loanPaydownPct comes first, then each destination pct, remainder to the account', () => {
    const s = base();
    s.policies.push(policy({ loanBalanceCents: 50000, loanAprPct: 0, cashValueCents: 100000, premiumDay: 28 }));
    s.loanPaydownPct = 0.2;
    s.extra = [{ id: 'inv', name: 'Investments', pct: 0.5 }, { id: 'res', name: 'Reserve', pct: 0.25 }];
    s.trading.manual = { '2027-01-01': 10000 };
    const r = simulate(s, { days: 1 });
    const ev = r.days[0].events.filter((e) => e.step === 7);
    assert.deepEqual(ev.map((e) => [e.kind, e.amountCents]), [
      ['loan-paydown', 2000], ['move-up', 4000], ['move-up', 2000], ['to-account', 2000],
    ]);
    assert.equal(ev[1].label, 'Moved $40 up to Investments');
    assert.equal(r.end.loanCents, 48000);
    assert.deepEqual(r.totals.movedUpCents, { Investments: 4000, Reserve: 2000 });
    assert.deepEqual(r.days[0].investedByDest, { Investments: 4000, Reserve: 2000 });
    assert.equal(r.end.accountCents, 2000);
  });

  test('when shares add to 100%, rounding cents go to the last destination, not the account', () => {
    const s = base(); // Investments 70% / Reserve 30%
    s.trading.manual = { '2027-01-01': 6966 };
    const r = simulate(s, { days: 1 });
    assert.deepEqual(r.totals.movedUpCents, { Investments: 4876, Reserve: 2090 });
    assert.equal(r.end.accountCents, 0);
    assert.ok(!r.days[0].events.some((e) => e.kind === 'to-account'));
  });

  test('profits are held back for a card due within 7 days', () => {
    const s = base();
    house(s, 3).card = card({ dueDay: 5 });
    house(s, 3).expenses.push(exp('phone', 'Phone', 30000, 1));
    s.trading.manual = { '2027-01-01': 50000 };
    const r = simulate(s, { days: 5 });
    assert.equal(r.days[0].profitsPool, 30000);          // held for the card
    assert.equal(r.days[0].investedByDest.Investments, 14000); // 20000 × 0.7
    assert.equal(r.days[4].cards[3], 0);
    assert.equal(r.days[4].profitsPool, 0);
  });
});

describe('scenarios', () => {
  test('as profits fall (100% → 50% → 0%), card interest and loan growth rise', () => {
    const s = base();
    s.trading = { mode: 'target', targetPct: 1, manual: {} };
    s.account.balanceCents = 15000;
    s.policies.push(policy({ loanBalanceCents: 2000000, loanAprPct: 5, cashValueCents: 3000000, premiumDay: 28 }));
    s.loanPaydownPct = 0.5;
    house(s, 3).card = card({ dueDay: 7, aprPct: 24 });
    house(s, 3).expenses.push(exp('phone', 'Phone', 20000, 1));
    const [full, half, none] = scenarios(s);
    assert.deepEqual([full.profitPct, half.profitPct, none.profitPct], [1, 0.5, 0]);
    assert.ok(full.cardInterestCents <= half.cardInterestCents);
    assert.ok(half.cardInterestCents < none.cardInterestCents);
    assert.equal(full.cardInterestCents, 0);
    assert.ok(full.loanEndCents < half.loanEndCents);
    assert.ok(half.loanEndCents < none.loanEndCents);
    assert.ok(full.movedUpCents > half.movedUpCents && none.movedUpCents === 0);
    assert.ok(full.cardBalanceEndCents <= half.cardBalanceEndCents && half.cardBalanceEndCents <= none.cardBalanceEndCents);
  });
});

describe('whereYouAre', () => {
  test('gap math, totals and goal gaps', () => {
    const s = base();
    s.account.balanceCents = 250000;
    s.policies.push(policy({ monthlyPremiumCents: 50000, monthlyOverfundCents: 20000, cashValueCents: 1000000, loanBalanceCents: 240000, loanAprPct: 5 }));
    house(s, 4).card = card({ limitCents: 300000, balanceCents: 40000 });
    house(s, 4).expenses.push(exp('rent', 'Rent', 200000, 1));
    s.income.push({ id: 'pay', name: 'Paycheck', amountCents: 220000, frequency: 'monthly', day: 1, landsIn: 'account' });
    s.goals = { monthlyPassiveIncomeCents: 500000, investmentsCents: 10000000 };
    const w = whereYouAre(s);
    assert.equal(w.cashCents, 250000);
    assert.equal(w.cashValueCents, 1000000);
    assert.equal(w.loanCents, 240000);
    assert.equal(w.availableToBorrowCents, 900000 - 240000);
    assert.equal(w.cardBalancesCents, 40000);
    assert.equal(w.cardLimitsCents, 300000);
    assert.equal(w.monthlyExpensesCents, 200000);
    assert.equal(w.monthlyIncomeCents, 220000);
    assert.equal(w.monthlyGapCents, 200000 + 1000 + 50000 - 220000); // = 31000 short
    assert.equal(w.netWorthCents, 250000 + 1000000 - 240000 - 40000);
    assert.equal(w.goalGaps.investmentsCents, 10000000);
    assert.equal(w.goalGaps.monthlyPassiveIncomeCents, 500000); // manual mode, no days entered
    assert.deepEqual(w.goals, s.goals);
  });
});

describe('hourly', () => {
  test('per-hour in, burn, net and today so far (local time)', () => {
    const s = base();
    house(s, 4).expenses.push(exp('rent', 'Rent', 730000, 1));
    s.income.push({ id: 'pay', name: 'Paycheck', amountCents: 1460000, frequency: 'monthly', day: 1, landsIn: 'account' });
    const at = new Date(2027, 0, 5, 6, 30, 0); // 6.5 hours into the local day
    const h = hourly(s, at);
    assert.equal(h.inPerHourCents, 2000);
    assert.equal(h.burnPerHourCents, 1000);
    assert.equal(h.netPerHourCents, 1000);
    assert.deepEqual(h.todaySoFar, { inCents: 13000, burnCents: 6500 });
  });
});

describe('validate', () => {
  test('catches bad input without throwing', () => {
    assert.equal(validate(null).ok, false);
    assert.equal(validate('nope').ok, false);
    assert.doesNotThrow(() => validate({ houses: 'x', policies: [null], extra: [{}] }));
    const s = defaultState('2027-01-01');
    s.startDate = '2027-02-30';
    s.account.balanceCents = 10.5;
    s.policies.push(policy({ maxLoanPct: 1.5 }));
    s.borrowPlan = { policyId: 'missing', amountCents: 100, day: 1 };
    house(s, 3).card = card({ dueDay: 0 });
    house(s, 3).expenses.push(exp('a', 'A', -5, 40, 'daily'));
    s.income.push({ id: 'a', name: 'Dup id', amountCents: 1, frequency: 'monthly', day: 1, landsIn: 'house:13' });
    s.extra = [{ id: 'x', name: 'Investments', pct: 0.8 }, { id: 'y', name: 'Reserve', pct: 0.5 }];
    s.trading.manual = { 'not-a-date': 5 };
    const { ok, errors } = validate(s);
    assert.equal(ok, false);
    const paths = errors.map((e) => e.path);
    for (const p of [
      'startDate', 'account.balanceCents', 'policies[0].maxLoanPct', 'borrowPlan.policyId',
      'houses[2].card.dueDay', 'houses[2].expenses[0].amountCents', 'houses[2].expenses[0].dueDay',
      'houses[2].expenses[0].frequency', 'income[0].id', 'income[0].landsIn', 'extra', 'trading.manual.not-a-date',
    ]) assert.ok(paths.includes(p), `expected an error at ${p}; got ${paths.join(', ')}`);
    assert.ok(errors.every((e) => typeof e.message === 'string' && e.message.length > 0));
  });

  test('a getter that throws is reported, not thrown', () => {
    const s = defaultState('2027-01-01');
    Object.defineProperty(s, 'houses', { get() { throw new Error('boom'); }, enumerable: true });
    const r = validate(s);
    assert.equal(r.ok, false);
    assert.match(r.errors[0].message, /boom/);
  });
});

describe('purity', () => {
  test('no function mutates the input state', () => {
    const s = base();
    s.trading = { mode: 'target', targetPct: 1, manual: {} };
    s.account.balanceCents = 50000;
    s.policies.push(policy({ monthlyPremiumCents: 10000, cashValueCents: 500000, loanBalanceCents: 100000 }));
    s.borrowPlan = { policyId: 'p1', amountCents: 200000, day: 2 };
    s.loanPaydownPct = 0.3;
    house(s, 3).card = card({ dueDay: 6, balanceCents: 12000 });
    house(s, 3).expenses.push(exp('phone', 'Phone', 30000, 1));
    s.income.push({ id: 'pay', name: 'Paycheck', amountCents: 100000, frequency: 'biweekly', day: 3, landsIn: 'house:3' });
    const snapshot = JSON.stringify(s);
    simulate(s, { days: 45 });
    scenarios(s);
    monthlyNumbers(s);
    whereYouAre(s);
    hourly(s, new Date(2027, 0, 1, 12));
    validate(s);
    assert.equal(JSON.stringify(s), snapshot);
  });

  test('deterministic: same input, same output', () => {
    const s = base();
    s.trading = { mode: 'target', targetPct: 0.7, manual: {} };
    s.policies.push(policy({ cashValueCents: 500000, loanBalanceCents: 100000 }));
    house(s, 3).card = card({ dueDay: 6 });
    house(s, 3).expenses.push(exp('phone', 'Phone', 30000, 1));
    assert.deepEqual(simulate(s, { days: 40 }), simulate(s, { days: 40 }));
  });
});

// ---------------------------------------------------------------------------
// Property test: money is conserved every day.
//
// Let A = account, P = profits pool, C = sum of card balances, L = sum of
// policy loans, V = sum of cash values, D = sum moved up to destinations.
// For each day, with Δ = today's end value − yesterday's end value (day 0
// compares with the starting state), and each name below = the sum of that
// day's event amounts of that kind:
//
//   ΔA + ΔP = income + income-extra + borrow + profit
//             − premium − overfund − paid-from-account
//             − card-payment − loan-paydown − move-up
//   ('to-account' and 'fill' move money A↔P or just describe a borrow, so
//    they don't appear.)
//   ΔC = charge + card-interest − card-payment − income-card
//   ΔL = borrow + loan-interest − loan-paydown
//   ΔV = cash-value
//   ΔD = move-up
//
// And over the run, the totals equal the sums of the matching events.
// ---------------------------------------------------------------------------

function randomState(rand) {
  const ri = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = (xs) => xs[ri(0, xs.length - 1)];
  const s = defaultState(`2027-${String(ri(1, 12)).padStart(2, '0')}-${String(ri(1, 28)).padStart(2, '0')}`);
  s.account.balanceCents = ri(-50000, 2000000);
  const nPol = ri(0, 2);
  for (let i = 0; i < nPol; i++) {
    s.policies.push(policy({
      id: `p${i}`, name: `Policy ${i}`,
      monthlyPremiumCents: ri(0, 100000), monthlyOverfundCents: ri(0, 100000),
      cashValueCents: ri(0, 3000000), loanBalanceCents: ri(0, 1000000),
      loanAprPct: ri(0, 12), maxLoanPct: rand(), baseCreditPct: rand(), overfundCreditPct: rand(),
      premiumDay: ri(1, 31),
    }));
  }
  if (nPol && rand() < 0.8) s.borrowPlan = { policyId: `p${ri(0, nPol - 1)}`, amountCents: ri(0, 1500000), day: ri(1, 31) };
  let eid = 0;
  for (const h of s.houses) {
    if (rand() < 0.5) h.card = card({ limitCents: ri(0, 600000), balanceCents: ri(0, 200000), aprPct: ri(0, 30), dueDay: ri(1, 31) });
    const n = ri(0, 3);
    for (let j = 0; j < n; j++) {
      const freq = pick(['monthly', 'weekly', 'yearly', 'once']);
      const e = exp(`e${eid++}`, `Bill ${eid}`, ri(0, 150000), ri(1, 31), freq);
      if (rand() < 0.2) e.startDate = s.startDate;
      h.expenses.push(e);
    }
  }
  const nInc = ri(0, 4);
  for (let i = 0; i < nInc; i++) {
    s.income.push({
      id: `i${i}`, name: `Income ${i}`, source: 'Practice', amountCents: ri(0, 300000),
      frequency: pick(['monthly', 'biweekly', 'weekly', 'once']), day: ri(1, 31),
      landsIn: pick(['account', 'extra', `house:${ri(1, 12)}`]),
    });
  }
  if (rand() < 0.5) {
    s.trading = { mode: 'target', targetPct: rand() * 1.5, manual: {} };
  } else {
    const manual = {};
    for (let i = 0; i < 60; i++) {
      if (rand() < 0.6) {
        const d = new Date(Date.parse(`${s.startDate}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10);
        manual[d] = ri(0, 40000);
      }
    }
    s.trading = { mode: 'manual', targetPct: 1, manual };
  }
  s.loanPaydownPct = rand() < 0.5 ? 0 : rand();
  const a = rand();
  const b = rand() * (1 - a);
  s.extra = [{ id: 'inv', name: 'Investments', pct: a }, { id: 'res', name: 'Reserve', pct: b }];
  return s;
}

describe('property: money is conserved each day', () => {
  test('200 seeded random plans reconcile every day', () => {
    const rand = mulberry32(20261225);
    for (let run = 0; run < 200; run++) {
      const s = randomState(rand);
      assert.deepEqual(validate(s).errors, [], `run ${run} should be a valid plan`);
      const days = 20 + Math.floor(rand() * 50);
      const r = simulate(s, { days, profitPct: rand() < 0.3 ? rand() : undefined });

      let prev = {
        A: s.account.balanceCents,
        P: 0,
        C: s.houses.reduce((t, h) => t + (h.card ? h.card.balanceCents : 0), 0),
        L: s.policies.reduce((t, p) => t + p.loanBalanceCents, 0),
        V: s.policies.reduce((t, p) => t + p.cashValueCents, 0),
        D: 0,
      };
      for (const day of r.days) {
        const ev = day.events;
        for (const e of ev) {
          assert.ok(Number.isInteger(e.amountCents) && e.amountCents >= 0, `whole cents: ${JSON.stringify(e)}`);
          assert.ok(e.step >= 1 && e.step <= 7);
          assert.ok(typeof e.label === 'string' && e.label.length > 0);
        }
        const k = (kind) => sumKind(ev, kind);
        const cur = {
          A: day.account,
          P: day.profitsPool,
          C: Object.values(day.cards).reduce((t, v) => t + v, 0),
          L: day.loan,
          V: day.cashValue,
          D: Object.values(day.investedByDest).reduce((t, v) => t + v, 0),
        };
        const where = `run ${run}, ${day.date}`;
        assert.equal(
          (cur.A + cur.P) - (prev.A + prev.P),
          k('income') + k('income-extra') + k('borrow') + k('profit')
            - k('premium') - k('overfund') - k('paid-from-account')
            - k('card-payment') - k('loan-paydown') - k('move-up'),
          `account + pool, ${where}`,
        );
        assert.equal(cur.C - prev.C, k('charge') + k('card-interest') - k('card-payment') - k('income-card'), `cards, ${where}`);
        assert.equal(cur.L - prev.L, k('borrow') + k('loan-interest') - k('loan-paydown'), `loan, ${where}`);
        assert.equal(cur.V - prev.V, k('cash-value'), `cash value, ${where}`);
        assert.equal(cur.D - prev.D, k('move-up'), `moved up, ${where}`);
        assert.ok(cur.P >= 0 && Object.values(day.cards).every((v) => v >= 0) && cur.L >= 0, where);
        prev = cur;
      }

      const all = allEvents(r);
      const t = r.totals;
      assert.equal(t.premiumsPaidCents, sumKind(all, 'premium'));
      assert.equal(t.overfundPaidCents, sumKind(all, 'overfund'));
      assert.equal(t.borrowedCents, sumKind(all, 'borrow'));
      assert.equal(t.expensesChargedCents, sumKind(all, 'charge'));
      assert.equal(t.expensesPaidFromAccountCents, sumKind(all, 'paid-from-account'));
      assert.equal(t.profitsCents, sumKind(all, 'profit'));
      assert.equal(t.cardPaymentsCents, sumKind(all, 'card-payment') + sumKind(all, 'income-card'));
      assert.equal(t.cardInterestCents, sumKind(all, 'card-interest'));
      assert.equal(t.loanInterestCents, sumKind(all, 'loan-interest'));
      assert.equal(t.loanRepaidCents, sumKind(all, 'loan-paydown'));
      assert.equal(t.incomeCents, sumKind(all, 'income') + sumKind(all, 'income-extra') + sumKind(all, 'income-card'));
      assert.equal(sumKind(all, 'move-up'), Object.values(t.movedUpCents).reduce((a, b) => a + b, 0));
      const last = r.days[r.days.length - 1];
      assert.equal(r.end.accountCents, last.account);
      assert.equal(r.end.loanCents, last.loan);
      assert.equal(r.end.cashValueCents, last.cashValue);
    }
  });
});
