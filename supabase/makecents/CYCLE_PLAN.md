# makeCENTS money cycle plan (Dec 25 2026)

Her cycle (her words, Dec 25): overfund whole life policies, borrow the allowed amount, the lump sum lands in
one account, every House lists its expenses and has its own sub-account and card, the cards pay the expenses
first, trading profits pay the cards, the extra moves up to the places she allocates (mostly investments),
other income shows where it came from and where it goes, and she can look each hour at money coming in vs
burning. PRACTICE NUMBERS ONLY. Nothing places trades or moves real money. She supplies bots/targets.

Step names (shared with the Wishopoly rulebook, keep exactly):
1 Where you are · 2 Fund the policy · 3 Borrow · 4 Fill the account · 5 Houses pay by card · 6 Profits pay the cards · 7 Extra moves up

## File ownership (one owner per file)
| Owner | Files |
|---|---|
| Cycle engine worker | `makecents/lib/cycle.js`, `makecents/tests/cycle.test.mjs` |
| Cycle UI worker | `makecents/cycle.html`, `makecents/app/cycle-ui.js`, `makecents/app/cycle-ui.css` |
| API/SQL worker | `supabase/makecents/002_cycle.sql`, `makecents/api/**` (incl. `_lib/schema-sql.js`, `_lib/migrate.js`), `makecents/package.json` |
| Lead | everything else (`economy.html`, `app/economy.js`, `index.html`, the practice artifact) |

## State shape (plain JSON, all money integer cents, dates 'YYYY-MM-DD')
```js
{
  version: 1,
  practice: true,
  startDate: '2026-12-26',            // first day the cycle runs
  account: { name: 'Family account', balanceCents: 0 },        // step 4 pool ("Fill the account")
  policies: [{ id, name, carrier, monthlyPremiumCents, monthlyOverfundCents,   // overfund = paid-up additions
               baseCreditPct: 0.6, overfundCreditPct: 0.9,  // share of premium/overfund that becomes cash value (practice guess, editable)
               cashValueCents, loanBalanceCents, loanAprPct: 5, maxLoanPct: 0.9, premiumDay: 1 }],
  borrowPlan: { policyId, amountCents, day: 1 },   // step 3: borrow this much on `day` of each month (capped at available)
  houses: [{ num: 1..12, name, card: { name, limitCents, balanceCents, aprPct, dueDay } | null,
             expenses: [{ id, name, amountCents, dueDay (1..31), frequency: 'monthly'|'weekly'|'yearly'|'once', startDate? }] }],
  income: [{ id, name, source, amountCents, frequency: 'monthly'|'biweekly'|'weekly'|'once', day, landsIn: 'account'|'extra'|'house:<num>' }],
  trading: { mode: 'target'|'manual', targetPct: 1.0,   // target mode: profits = targetPct × daily target
             manual: { 'YYYY-MM-DD': cents } },         // manual mode: profits she enters per day
  loanPaydownPct: 0,     // share of the extra that repays the policy loan before allocations (0..1)
  extra: [{ id, name: 'Investments', pct: 0.7 }, ...],  // step 7 destinations; pcts sum to <= 1, remainder stays in account
  goals: { monthlyPassiveIncomeCents, investmentsCents, debtFreeBy? }   // "where you're going"
}
```

## Engine API (`makecents/lib/cycle.js`, ES module, no deps, Node 20+ and browsers)
- `defaultState(startDate)` → state with the 12 House names (1 Family Business, 2 Treasury, 3 Telecom, 4 Real Estate,
  5 Operations, 6 Health Department, 7 Partnerships, 8 Insurance, 9 Education & Travel, 10 Media & Reputation,
  11 Foundation, 12 Dreams & Products), no expenses, no cards, extra = [{Investments 70%}, {Reserve 30%}].
- `validate(state)` → `{ ok, errors: [{ path, message }] }` (never throws; used before save).
- `availableToBorrow(policy)` = max(0, floor(cashValue × maxLoanPct) − loanBalance).
- `monthlyNumbers(state)` → `{ expensesCents, byHouse: {num: cents}, incomeCents, premiumsCents, overfundCents,
  loanInterestCents (monthly, on current balances), cardInterestIfCarriedCents, dailyTradingTargetCents, hourlyInCents, hourlyBurnCents }`
  - monthly normalization: weekly ×52/12, biweekly ×26/12, yearly /12, once → 0 (but included in simulate on its date).
  - dailyTradingTargetCents = ceil((monthly card-charged expenses + monthly loan interest) / 30.4375)  — what profits must make so cards are paid and the loan doesn't grow.
  - hourly in = (monthly income + monthly target profits)/730; hourly burn = (monthly expenses + loan interest + premiums + overfund)/730.
- `whereYouAre(state)` → `{ cashCents, cashValueCents, loanCents, availableToBorrowCents, cardBalancesCents, cardLimitsCents,
  monthlyExpensesCents, monthlyIncomeCents, monthlyGapCents (= expenses+interest+premiums − income; positive = short),
  goals, goalGaps: { monthlyPassiveIncomeCents: goal − (target profits per month), investmentsCents: goal − current investments(0) } , netWorthCents }`
- `simulate(state, { days = 30, profitPct } = {})` → day-by-day run starting at state.startDate, returning
  `{ days: [{ date, events: [{ step: 1..7, kind, label, amountCents, house?, from?, to? }], account, cards: {num: balance}, loan, cashValue, investedByDest }],
     totals: { premiumsPaidCents, overfundPaidCents, borrowedCents, expensesChargedCents, expensesPaidFromAccountCents, profitsCents,
               cardPaymentsCents, cardInterestCents, loanInterestCents, loanRepaidCents, movedUpCents: {destName: cents}, incomeCents },
     end: { accountCents, cardBalancesCents, loanCents, cashValueCents }, shortfalls: [{ date, kind: 'card'|'account', amountCents }] }`
  Daily order: (2) on premiumDay pay premium + overfund from account → cash value += premium×baseCreditPct + overfund×overfundCreditPct;
  (3) on borrowPlan.day borrow min(amount, available) → loan += x, account += x; income landing today → its landsIn;
  (5) every expense due today: charged to its House card if the House has one with room (balance + amount ≤ limit), else paid from account
  (if account short, record shortfall 'account' and let account go negative); (6) profits for the day
  (target mode: targetPct × dailyTradingTargetCents; manual: manual[date] ?? 0) go into a profits pool; on each card's dueDay the card's
  balance is paid from the profits pool first, then from the account; anything still unpaid stays on the card and accrues interest daily
  at aprPct/365 from then on (record shortfall 'card'); (7) at the end of each day, profits left in the pool beyond what's needed for
  card balances due in the next 7 days move up: first loanPaydownPct of it repays the policy loan, then each extra[i].pct of the rest goes
  to that destination, remainder to account. Policy loan accrues interest daily at loanAprPct/365 (added to loan balance).
  All rounding to whole cents, deterministic.
- `scenarios(state, pcts = [1, 0.5, 0], days = 30)` → `[{ profitPct, cardBalanceEndCents, cardInterestCents, loanEndCents, loanInterestCents, accountEndCents, movedUpCents }]`
  — shows what happens to the cards and the policy loan when profits fall short.
- `hourly(state, at = new Date())` → `{ inPerHourCents, burnPerHourCents, netPerHourCents, todaySoFar: { inCents, burnCents } }` (todaySoFar = per-hour × hours elapsed today, local time).

## Cycle UI (`makecents/cycle.html` + `app/cycle-ui.js`)
`mountCycle(rootEl, { engine, storage, mode })` where storage = `{ load(): Promise<state|null>, save(state): Promise<void> }`.
Seven step sections with the step names above, a sticky "Where you are" strip (cash, cash value, loan, cards, monthly gap),
an hourly in-vs-burn meter that ticks, a 30-day timeline of events grouped by step, a scenarios table (100%/50%/0% profits)
with plain sentences ("If trading makes half its target, the cards end the month at $X and cost $Y in interest"),
editors for policies, borrow plan, Houses (expenses + card), income, extra destinations, goals. Every figure labelled
"Practice" until real data is linked. Autosave (debounced 800 ms) through storage.save; "Saved" indicator.
Make Cents uses storage backed by Supabase table `cycle_plans`; the practice artifact uses the artifact db.
