// Tests for the makeCENTS split engine. Run: node --test tests/
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, daysBetween, todayISO, advanceDue, monthlyCents,
  planDay, payDue, requiredToday, houseSummary,
} from '../lib/engine.js';

const sum = (xs) => xs.reduce((s, x) => s + x.amount_cents, 0);

// Seeded PRNG (mulberry32) so the property tests are repeatable.
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('date math', () => {
  test('addDays across month ends, year ends and leap years', () => {
    assert.equal(addDays('2025-01-31', 1), '2025-02-01');
    assert.equal(addDays('2025-02-28', 1), '2025-03-01');
    assert.equal(addDays('2024-02-28', 1), '2024-02-29');
    assert.equal(addDays('2024-02-29', 1), '2024-03-01');
    assert.equal(addDays('2025-12-31', 1), '2026-01-01');
    assert.equal(addDays('2026-01-01', -1), '2025-12-31');
    assert.equal(addDays('2026-03-08', 0), '2026-03-08');
    assert.equal(addDays('2024-01-01', 366), '2025-01-01');
    // DST change dates in the US are no problem for pure UTC math
    assert.equal(addDays('2026-03-07', 2), '2026-03-09');
    assert.equal(addDays('2026-10-31', 2), '2026-11-02');
  });

  test('addDays rejects bad input', () => {
    assert.throws(() => addDays('2025-02-30', 1), TypeError);
    assert.throws(() => addDays('2025-2-3', 1), TypeError);
    assert.throws(() => addDays(null, 1), TypeError);
    assert.throws(() => addDays('2025-01-01', 1.5), TypeError);
  });

  test('daysBetween is b - a', () => {
    assert.equal(daysBetween('2025-01-01', '2025-01-31'), 30);
    assert.equal(daysBetween('2025-01-31', '2025-01-01'), -30);
    assert.equal(daysBetween('2024-02-01', '2024-03-01'), 29);
    assert.equal(daysBetween('2025-02-01', '2025-03-01'), 28);
    assert.equal(daysBetween('2024-01-01', '2025-01-01'), 366);
    assert.equal(daysBetween('2026-12-22', '2026-12-22'), 0);
  });

  test('todayISO uses the local calendar date', () => {
    assert.equal(todayISO(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
    assert.equal(todayISO(new Date(2024, 1, 29, 0, 0)), '2024-02-29');
    assert.match(todayISO(), /^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('advanceDue', () => {
  test('weekly, biweekly, once', () => {
    assert.equal(advanceDue({ frequency: 'weekly', next_due: '2025-12-29' }), '2026-01-05');
    assert.equal(advanceDue({ frequency: 'biweekly', next_due: '2024-02-20' }), '2024-03-05');
    assert.equal(advanceDue({ frequency: 'once', next_due: '2026-01-01' }), null);
  });

  test('monthly default and simple cases', () => {
    assert.equal(advanceDue({ next_due: '2026-01-15' }), '2026-02-15');
    assert.equal(advanceDue({ frequency: 'monthly', next_due: '2026-12-01' }), '2027-01-01');
  });

  test('monthly Jan 31 anchor: Jan 31 -> Feb 28 -> Mar 31 -> Apr 30', () => {
    const b = { frequency: 'monthly', next_due: '2025-01-31', due_day: 31 };
    const feb = advanceDue(b);
    assert.equal(feb, '2025-02-28');
    const mar = advanceDue({ ...b, next_due: feb });
    assert.equal(mar, '2025-03-31');
    assert.equal(advanceDue({ ...b, next_due: mar }), '2025-04-30');
    // leap year
    assert.equal(advanceDue({ ...b, next_due: '2024-01-31' }), '2024-02-29');
  });

  test('without due_day the day of next_due is the anchor (and drifts after a clamp)', () => {
    assert.equal(advanceDue({ frequency: 'monthly', next_due: '2025-01-31' }), '2025-02-28');
    assert.equal(advanceDue({ frequency: 'monthly', next_due: '2025-02-28' }), '2025-03-28');
  });

  test('invalid due_day falls back to the day of next_due', () => {
    assert.equal(advanceDue({ next_due: '2025-03-10', due_day: 0 }), '2025-04-10');
    assert.equal(advanceDue({ next_due: '2025-03-10', due_day: 32 }), '2025-04-10');
    assert.equal(advanceDue({ next_due: '2025-03-10', due_day: 'x' }), '2025-04-10');
  });

  test('yearly keeps the anchor, Feb 29 clamps and returns', () => {
    assert.equal(advanceDue({ frequency: 'yearly', next_due: '2025-06-30' }), '2026-06-30');
    const b = { frequency: 'yearly', due_day: 29, next_due: '2024-02-29' };
    const y25 = advanceDue(b);
    assert.equal(y25, '2025-02-28');
    const y26 = advanceDue({ ...b, next_due: y25 });
    const y27 = advanceDue({ ...b, next_due: y26 });
    assert.equal(advanceDue({ ...b, next_due: y27 }), '2028-02-29');
  });

  test('unknown frequency or bad date throws', () => {
    assert.throws(() => advanceDue({ frequency: 'daily', next_due: '2025-01-01' }), TypeError);
    assert.throws(() => advanceDue({ frequency: 'monthly', next_due: 'soon' }), TypeError);
  });
});

describe('monthlyCents', () => {
  test('normalizes each frequency and rounds', () => {
    assert.equal(monthlyCents({ frequency: 'monthly', amount_cents: 15000 }), 15000);
    assert.equal(monthlyCents({ frequency: 'weekly', amount_cents: 10000 }), 43333);
    assert.equal(monthlyCents({ frequency: 'biweekly', amount_cents: 10000 }), 21667);
    assert.equal(monthlyCents({ frequency: 'yearly', amount_cents: 120000 }), 10000);
    assert.equal(monthlyCents({ frequency: 'yearly', amount_cents: 100 }), 8);
    assert.equal(monthlyCents({ frequency: 'once', amount_cents: 99999 }), 0);
    assert.equal(monthlyCents({ amount_cents: 500 }), 500); // default monthly
  });

  test('bad amounts count as 0', () => {
    assert.equal(monthlyCents({ frequency: 'monthly', amount_cents: -5 }), 0);
    assert.equal(monthlyCents({ frequency: 'weekly', amount_cents: NaN }), 0);
    assert.equal(monthlyCents({ frequency: 'monthly' }), 0);
  });
});

describe('planDay', () => {
  const date = '2026-12-22';
  // rent: 30000 due in 10 days (daysLeft 11) -> share ceil(30000/11) = 2728
  // phone: 5000 due today (daysLeft 1) -> share 5000
  // gym: 2000, 500 funded, due in 2 days (daysLeft 3) -> share 500
  const bills = () => [
    { id: 'rent', house_id: 'h4', name: 'Rent', amount_cents: 30000, next_due: '2027-01-01', funded_cents: 0 },
    { id: 'phone', house_id: 'h3', name: 'Phone', amount_cents: 5000, next_due: '2026-12-22', funded_cents: 0 },
    { id: 'gym', house_id: 'h6', name: 'Gym', amount_cents: 2000, next_due: '2026-12-24', funded_cents: 500 },
  ];
  const REQUIRED = 2728 + 5000 + 500;

  test('computes daily shares and required', () => {
    const p = planDay({ bills: bills(), date, depositCents: 0 });
    assert.equal(p.requiredCents, REQUIRED);
    assert.equal(requiredToday({ bills: bills(), date }), REQUIRED);
    const byId = Object.fromEntries(p.perBill.map((b) => [b.bill_id, b]));
    assert.equal(byId.rent.daysLeft, 11);
    assert.equal(byId.rent.dailyShareCents, 2728);
    assert.equal(byId.phone.daysLeft, 1);
    assert.equal(byId.gym.remainingCents, 1500);
    assert.equal(byId.gym.dailyShareCents, 500);
    // perBill is in funding order
    assert.deepEqual(p.perBill.map((b) => b.bill_id), ['phone', 'gym', 'rent']);
    assert.equal(p.allocations.length, 0);
    assert.equal(p.shortfallCents, REQUIRED);
  });

  test('deposit exactly covers required', () => {
    const p = planDay({ bills: bills(), date, depositCents: REQUIRED, surplusHouseId: 'h2' });
    assert.equal(p.surplusCents, 0);
    assert.equal(p.shortfallCents, 0);
    assert.equal(sum(p.allocations), REQUIRED);
    assert.ok(p.allocations.every((a) => a.kind === 'bill'));
    for (const b of p.perBill) assert.equal(b.allocatedCents, b.dailyShareCents);
    assert.deepEqual(p.perHouse.h4, { targetCents: 2728, fundedCents: 2728, gapCents: 0 });
    assert.equal(p.perHouse.h2, undefined);
  });

  test('deposit exceeds required: extra pre-funds in due order, then surplus', () => {
    // extra 1200: gym (due first after phone) has room 1000, rent gets 200
    let p = planDay({ bills: bills(), date, depositCents: REQUIRED + 1200, surplusHouseId: 'h2' });
    let byId = Object.fromEntries(p.perBill.map((b) => [b.bill_id, b]));
    assert.equal(byId.phone.allocatedCents, 5000);
    assert.equal(byId.gym.allocatedCents, 1500);
    assert.equal(byId.rent.allocatedCents, 2928);
    assert.equal(p.surplusCents, 0);
    assert.equal(sum(p.allocations), REQUIRED + 1200);

    // enough to fully fund everything: 30000 + 5000 + 1500 = 36500
    p = planDay({ bills: bills(), date, depositCents: 40000, surplusHouseId: 'h2' });
    byId = Object.fromEntries(p.perBill.map((b) => [b.bill_id, b]));
    assert.equal(byId.rent.allocatedCents, 30000);
    assert.equal(p.surplusCents, 3500);
    const surplus = p.allocations.filter((a) => a.kind === 'surplus');
    assert.deepEqual(surplus, [{ bill_id: null, house_id: 'h2', amount_cents: 3500, kind: 'surplus' }]);
    assert.equal(sum(p.allocations), 40000);
    assert.deepEqual(p.perHouse.h2, { targetCents: 0, fundedCents: 3500, gapCents: 0 });
  });

  test('surplus to a House that also has bills adds to its funded only', () => {
    const p = planDay({ bills: bills(), date, depositCents: 40000, surplusHouseId: 'h4' });
    assert.deepEqual(p.perHouse.h4, { targetCents: 2728, fundedCents: 33500, gapCents: 0 });
  });

  test('deposit falls short: earliest due first, each up to its share', () => {
    let p = planDay({ bills: bills(), date, depositCents: 5300 });
    let byId = Object.fromEntries(p.perBill.map((b) => [b.bill_id, b]));
    assert.equal(byId.phone.allocatedCents, 5000);
    assert.equal(byId.gym.allocatedCents, 300);
    assert.equal(byId.rent.allocatedCents, 0);
    assert.equal(p.shortfallCents, REQUIRED - 5300);
    assert.equal(p.surplusCents, 0);
    assert.equal(sum(p.allocations), 5300);
    assert.deepEqual(p.allocations.map((a) => a.bill_id), ['phone', 'gym']); // zero rows omitted
    assert.deepEqual(p.perHouse.h6, { targetCents: 500, fundedCents: 300, gapCents: 200 });
    assert.deepEqual(p.perHouse.h4, { targetCents: 2728, fundedCents: 0, gapCents: 2728 });

    p = planDay({ bills: bills(), date, depositCents: 1 });
    byId = Object.fromEntries(p.perBill.map((b) => [b.bill_id, b]));
    assert.equal(byId.phone.allocatedCents, 1);
  });

  test('ties: same due date -> bigger amount first, then id', () => {
    const tie = [
      { id: 'b', house_id: 'h1', amount_cents: 1000, next_due: date, funded_cents: 0 },
      { id: 'a', house_id: 'h1', amount_cents: 1000, next_due: date, funded_cents: 0 },
      { id: 'c', house_id: 'h1', amount_cents: 3000, next_due: date, funded_cents: 0 },
    ];
    const p = planDay({ bills: tie, date, depositCents: 3500 });
    assert.deepEqual(p.perBill.map((b) => b.bill_id), ['c', 'a', 'b']);
    assert.deepEqual(p.perBill.map((b) => b.allocatedCents), [3000, 500, 0]);
  });

  test('overdue bills are treated as due today', () => {
    const p = planDay({
      bills: [{ id: 'late', house_id: 'h8', amount_cents: 7777, next_due: '2026-12-01', funded_cents: 777 }],
      date, depositCents: 0,
    });
    assert.equal(p.perBill[0].daysLeft, 1);
    assert.equal(p.perBill[0].dailyShareCents, 7000);
    assert.equal(p.requiredCents, 7000);
  });

  test('overdue bills are funded before ones due later', () => {
    const p = planDay({
      bills: [
        { id: 'today', house_id: 'h1', amount_cents: 1000, next_due: date, funded_cents: 0 },
        { id: 'late', house_id: 'h1', amount_cents: 500, next_due: '2026-12-20', funded_cents: 0 },
      ],
      date, depositCents: 600,
    });
    assert.deepEqual(p.perBill.map((b) => [b.bill_id, b.allocatedCents]), [['late', 500], ['today', 100]]);
  });

  test('inactive bills are ignored', () => {
    const p = planDay({
      bills: [...bills(), { id: 'old', house_id: 'h9', amount_cents: 99999, next_due: date, funded_cents: 0, active: false }],
      date, depositCents: REQUIRED,
    });
    assert.equal(p.requiredCents, REQUIRED);
    assert.ok(!p.perBill.some((b) => b.bill_id === 'old'));
    assert.equal(p.perHouse.h9, undefined);
  });

  test('fully funded and over-funded bills need nothing', () => {
    const p = planDay({
      bills: [{ id: 'x', house_id: 'h1', amount_cents: 1000, next_due: '2027-01-10', funded_cents: 1500 }],
      date, depositCents: 250, surplusHouseId: 'h2',
    });
    assert.equal(p.requiredCents, 0);
    assert.equal(p.perBill[0].remainingCents, 0);
    assert.equal(p.surplusCents, 250);
    assert.equal(sum(p.allocations), 250);
  });

  test('no bills: whole deposit is surplus (house_id null if none given)', () => {
    const p = planDay({ bills: [], date, depositCents: 1000 });
    assert.deepEqual(p.allocations, [{ bill_id: null, house_id: null, amount_cents: 1000, kind: 'surplus' }]);
    assert.deepEqual(p.perHouse, {});
  });

  test('bad amounts count as 0; bad deposit throws; bad dates throw', () => {
    const p = planDay({
      bills: [
        { id: 'n', house_id: 'h1', amount_cents: NaN, next_due: date },
        { id: 'neg', house_id: 'h1', amount_cents: -500, next_due: date, funded_cents: -100 },
        { id: 'ok', house_id: 'h1', amount_cents: 300, next_due: date, funded_cents: 'abc' },
      ],
      date, depositCents: 300,
    });
    assert.equal(p.requiredCents, 300);
    assert.equal(sum(p.allocations), 300);
    assert.throws(() => planDay({ bills: [], date, depositCents: -1 }), RangeError);
    assert.throws(() => planDay({ bills: [], date, depositCents: NaN }), RangeError);
    assert.throws(() => planDay({ bills: [], date, depositCents: Infinity }), RangeError);
    assert.throws(() => planDay({ bills: [], date: '12/22/2026', depositCents: 0 }), TypeError);
    assert.throws(() => planDay({ bills: [{ id: 'z', amount_cents: 1, next_due: 'nope' }], date }), TypeError);
  });

  test('returns integer cents everywhere', () => {
    const p = planDay({ bills: bills(), date, depositCents: 12345.6, surplusHouseId: 'h2' });
    assert.equal(p.depositCents, 12346);
    for (const a of p.allocations) assert.ok(Number.isInteger(a.amount_cents));
    assert.equal(sum(p.allocations), 12346);
  });

  test('property: allocations always sum to the deposit and respect limits', () => {
    const rand = mulberry32(20261222);
    const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
    const freqs = ['weekly', 'biweekly', 'monthly', 'yearly', 'once'];
    for (let iter = 0; iter < 2000; iter++) {
      const day = addDays('2026-01-01', int(0, 730));
      const n = int(0, 12);
      const list = [];
      for (let i = 0; i < n; i++) {
        const amount = int(1, 500000);
        list.push({
          id: `b${i}`,
          house_id: `h${int(1, 13)}`,
          name: `Bill ${i}`,
          amount_cents: amount,
          frequency: freqs[int(0, 4)],
          next_due: addDays(day, int(-20, 400)),
          funded_cents: rand() < 0.3 ? int(0, amount + 1000) : 0,
          active: rand() > 0.1,
        });
      }
      const deposit = rand() < 0.1 ? 0 : int(0, 300000);
      const p = planDay({ bills: list, date: day, depositCents: deposit, surplusHouseId: 'h2' });

      assert.equal(sum(p.allocations), deposit, `iter ${iter}: allocations must equal deposit`);
      assert.equal(p.requiredCents, requiredToday({ bills: list, date: day }));
      const totalRemaining = p.perBill.reduce((s, b) => s + b.remainingCents, 0);
      const billMoney = p.perBill.reduce((s, b) => s + b.allocatedCents, 0);
      assert.equal(billMoney, Math.min(deposit, totalRemaining));
      assert.equal(p.surplusCents, deposit - billMoney);
      assert.equal(p.shortfallCents, Math.max(0, p.requiredCents - deposit));
      for (const b of p.perBill) {
        assert.ok(Number.isInteger(b.allocatedCents) && b.allocatedCents >= 0);
        assert.ok(b.allocatedCents <= b.remainingCents);
        if (deposit >= p.requiredCents) assert.ok(b.allocatedCents >= b.dailyShareCents);
        else assert.ok(b.allocatedCents <= b.dailyShareCents);
      }
      for (const a of p.allocations) assert.ok(a.amount_cents > 0);
      const housesFunded = Object.values(p.perHouse).reduce((s, h) => s + h.fundedCents, 0);
      assert.equal(housesFunded, deposit);
    }
  });

  test('property: depositing requiredToday every day funds every bill by its due date', () => {
    const rand = mulberry32(42);
    const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
    for (let iter = 0; iter < 100; iter++) {
      const start = addDays('2026-01-01', int(0, 365));
      const list = Array.from({ length: int(1, 6) }, (_, i) => ({
        id: `b${i}`, house_id: `h${i}`, amount_cents: int(100, 200000),
        next_due: addDays(start, int(0, 60)), funded_cents: 0,
      }));
      for (let d = 0; d <= 60; d++) {
        const day = addDays(start, d);
        const p = planDay({ bills: list, date: day, depositCents: requiredToday({ bills: list, date: day }) });
        for (const b of p.perBill) list.find((x) => x.id === b.bill_id).funded_cents += b.allocatedCents;
        for (const b of list) {
          if (b.next_due === day) assert.equal(b.funded_cents, b.amount_cents, `iter ${iter} ${b.id}`);
        }
      }
    }
  });
});

describe('payDue', () => {
  const date = '2026-12-22';
  test('pays due and overdue active bills; reports short ones', () => {
    const out = payDue({
      date,
      bills: [
        { id: 'a', house_id: 'h1', name: 'Phone', amount_cents: 5000, funded_cents: 5000, next_due: date, frequency: 'monthly' },
        { id: 'b', house_id: 'h2', name: 'Car', amount_cents: 30000, funded_cents: 12000, next_due: '2026-12-20', frequency: 'weekly' },
        { id: 'c', house_id: 'h3', name: 'Later', amount_cents: 100, funded_cents: 100, next_due: '2026-12-23' },
        { id: 'd', house_id: 'h4', name: 'Off', amount_cents: 100, funded_cents: 0, next_due: date, active: false },
        { id: 'e', house_id: 'h5', name: 'Gift', amount_cents: 2500, funded_cents: 9000, next_due: date, frequency: 'once' },
      ],
    });
    assert.deepEqual(out, [
      { bill_id: 'a', house_id: 'h1', bill_name: 'Phone', amount_due_cents: 5000, paid_cents: 5000, status: 'paid', next_due: '2027-01-22' },
      { bill_id: 'b', house_id: 'h2', bill_name: 'Car', amount_due_cents: 30000, paid_cents: 12000, status: 'short', next_due: '2026-12-27' },
      { bill_id: 'e', house_id: 'h5', bill_name: 'Gift', amount_due_cents: 2500, paid_cents: 2500, status: 'paid', next_due: null },
    ]);
  });

  test('monthly anchor via due_day carries through payDue', () => {
    const [r] = payDue({
      date: '2025-02-28',
      bills: [{ id: 'r', house_id: 'h4', name: 'Rent', amount_cents: 1, funded_cents: 0, next_due: '2025-02-28', due_day: 31 }],
    });
    assert.equal(r.status, 'short');
    assert.equal(r.paid_cents, 0);
    assert.equal(r.next_due, '2025-03-31');
  });

  test('empty and invalid input', () => {
    assert.deepEqual(payDue({ bills: [], date }), []);
    assert.throws(() => payDue({ bills: [], date: 'today' }), TypeError);
  });
});

describe('requiredToday', () => {
  test('sums daily shares of active bills', () => {
    const date = '2026-12-22';
    const bills = [
      { id: 'a', house_id: 'h1', amount_cents: 1000, next_due: '2026-12-31', funded_cents: 0 }, // 10 days -> 100
      { id: 'b', house_id: 'h1', amount_cents: 1001, next_due: '2026-12-31', funded_cents: 0 }, // ceil(100.1) -> 101
      { id: 'c', house_id: 'h2', amount_cents: 999, next_due: '2026-12-01', funded_cents: 0 }, // overdue -> 999
      { id: 'd', house_id: 'h2', amount_cents: 5000, next_due: date, funded_cents: 0, active: false },
    ];
    assert.equal(requiredToday({ bills, date }), 100 + 101 + 999);
    assert.equal(requiredToday({ bills: [], date }), 0);
  });
});

describe('houseSummary', () => {
  test('per House monthly total, next bill and daily share', () => {
    const date = '2026-12-22';
    const houses = [
      { id: 'h3', num: 3, type: 'Telecom' },
      { id: 'h4', num: 4, type: 'Real Estate' },
      { id: 'h11', num: 11, type: 'Foundation' },
    ];
    const bills = [
      { id: 'phone', house_id: 'h3', name: 'Phone', amount_cents: 6000, frequency: 'monthly', next_due: '2026-12-31', funded_cents: 0 },
      { id: 'net', house_id: 'h3', name: 'Internet', amount_cents: 1000, frequency: 'weekly', next_due: '2026-12-25', funded_cents: 0 },
      { id: 'rent', house_id: 'h4', name: 'Rent', amount_cents: 200000, frequency: 'monthly', next_due: '2027-01-01', funded_cents: 100000 },
      { id: 'tax', house_id: 'h4', name: 'Tax', amount_cents: 120000, frequency: 'yearly', next_due: '2027-04-15', funded_cents: 0, active: false },
    ];
    const out = houseSummary({ houses, bills, date });
    assert.equal(out.length, 3);
    assert.deepEqual(out[0], {
      house_id: 'h3', num: 3, type: 'Telecom',
      monthlyCents: 6000 + 4333,
      dailyShareCents: Math.ceil(6000 / 10) + Math.ceil(1000 / 4),
      billCount: 2,
      nextBill: { bill_id: 'net', name: 'Internet', next_due: '2026-12-25', amount_cents: 1000 },
    });
    assert.equal(out[1].monthlyCents, 200000); // inactive yearly tax excluded
    assert.equal(out[1].dailyShareCents, Math.ceil(100000 / 11));
    assert.equal(out[1].nextBill.bill_id, 'rent');
    assert.deepEqual(out[2], {
      house_id: 'h11', num: 11, type: 'Foundation', monthlyCents: 0, dailyShareCents: 0, billCount: 0, nextBill: null,
    });
  });
});
