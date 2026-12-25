# makeCENTS Phase 1 build plan (Dec 22 2026)

Goal: sign-in, a private Home Economy per family (12 Houses + Bull 13 copied from a template),
bills per House, a daily deposit split across Houses by their bills (practice money only),
daily targets per House for her trading bots (data only), $22 checkout in Stripe test mode,
Plaid sandbox balances (read only), Kings chat on the Claude API (optional), demo form -> leads.
No real money moves. Vercel project root = `makecents/` (static site + `api/` serverless functions).

## File ownership (one owner per file — never edit another owner's file)
| Owner | Files |
|---|---|
| Engine worker | `makecents/lib/engine.js`, `makecents/tests/engine.test.mjs` |
| SQL worker | `supabase/makecents/001_phase1.sql` (repo root, NOT inside makecents/) |
| API worker | `makecents/api/**`, `makecents/package.json`, `makecents/vercel.json` |
| Lead (me) | `makecents/index.html`, `makecents/economy.html`, `makecents/app/**`, this plan |

## Money + dates conventions
- All money is integer cents (`*_cents`). Never floats in storage or engine math.
- Dates are `'YYYY-MM-DD'` strings, calendar math only (no time zones). "today" is passed in.

## Database (Supabase, schema `public`)
- `house_templates(num int pk 1..13, type text, purpose text)` seeded with the 12 Houses + 13 "Bull 13 · Economy line".
  1 Family Business, 2 Treasury, 3 Telecom, 4 Real Estate, 5 Operations, 6 Health Department, 7 Partnerships,
  8 Insurance, 9 Education & Travel, 10 Media & Reputation, 11 Foundation, 12 Dreams & Products, 13 Bull 13 · Economy line.
- `families(id uuid pk default gen_random_uuid(), name text not null, owner uuid not null references auth.users,
  plan text not null default 'free' check in ('free','founding'), daily_deposit_cents bigint not null default 0,
  auto_deposit boolean not null default false, bot_token_hash text, created_at timestamptz default now())`
- `family_members(family_id uuid references families on delete cascade, user_id uuid references auth.users on delete cascade,
  role text not null default 'member' check in ('owner','member'), primary key(family_id,user_id))`
- `houses(id uuid pk, family_id uuid not null fk cascade, num int not null 1..13, type text not null, purpose text,
  envelope_cents bigint not null default 0, unique(family_id,num))`
- `bills(id uuid pk, family_id uuid fk cascade, house_id uuid not null references houses on delete cascade, name text not null,
  amount_cents bigint not null check > 0, frequency text not null default 'monthly' check in ('weekly','biweekly','monthly','yearly','once'),
  next_due date not null, pays_with text, autopay boolean not null default false, funded_cents bigint not null default 0,
  active boolean not null default true, created_at timestamptz default now())`
- `deposits(id uuid pk, family_id fk cascade, amount_cents bigint not null check >0, deposited_on date not null,
  source text not null default 'manual' check in ('manual','auto'), created_by uuid, created_at timestamptz default now())`
  + unique index on (family_id, deposited_on) where source='auto'.
- `allocations(id uuid pk, deposit_id uuid not null references deposits on delete cascade, family_id fk cascade,
  house_id uuid not null references houses on delete cascade, bill_id uuid references bills on delete set null,
  amount_cents bigint not null, kind text not null check in ('bill','surplus'))`
- `bill_payments(id uuid pk, family_id fk cascade, bill_id uuid references bills on delete set null, house_id uuid references houses on delete set null,
  bill_name text, amount_due_cents bigint, paid_cents bigint not null, paid_on date not null, status text check in ('paid','short'),
  created_at timestamptz default now())`
- `house_targets(family_id fk cascade, house_id uuid references houses on delete cascade, on_date date not null,
  target_cents bigint not null default 0, funded_cents bigint not null default 0, bot_result_cents bigint not null default 0,
  updated_at timestamptz default now(), primary key(family_id,house_id,on_date))`
- `plaid_items(id uuid pk, family_id fk cascade, item_id text unique not null, access_token text not null,
  institution_name text, created_at timestamptz default now())` — RLS ON, NO client policies (service role only).
- `purchases(id uuid pk, family_id uuid references families on delete set null, user_id uuid, stripe_session_id text unique not null,
  amount_cents bigint, status text, created_at timestamptz default now())` — clients may select their own family's rows only.
- `leads(id uuid pk, name text, email text not null, message text, source text default 'makecents', created_at timestamptz default now())` — service role only.
- Helper `public.is_family_member(fid uuid) returns boolean` (security definer, stable, `set search_path = public`).
- RPC `public.create_family(p_name text) returns uuid` (security definer): requires auth.uid(); inserts family (owner=auth.uid()),
  owner membership, copies all 13 house_templates rows into houses. If the caller already owns a family, returns that id instead.
- RLS: families select/update by members (update limited by policy to members; owner column must not change);
  family_members select by members; houses select/update by members (insert/delete only via create_family);
  bills full CRUD by members (with check that house belongs to same family); deposits, allocations, bill_payments,
  house_targets, purchases: select by members only (writes come from the API with the service role).

## Engine (`makecents/lib/engine.js`, ES module, no deps, works in browser and Node 20+)
Exports:
- `addDays(date, n)`, `daysBetween(a, b)` (b - a in days), `todayISO(d = new Date())` (local calendar date).
- `advanceDue(bill)` → next `next_due` after the current one per frequency (monthly keeps day-of-month, clamps to month end, e.g. Jan 31 → Feb 28 → Mar 31 by remembering the anchor day = day of original next_due; yearly likewise; weekly +7; biweekly +14; once → null).
- `monthlyCents(bill)` → normalized monthly cost (weekly*52/12, biweekly*26/12, yearly/12, once → 0), rounded.
- `planDay({ bills, date, depositCents, surplusHouseId })`
  bills: `[{ id, house_id, name, amount_cents, next_due, funded_cents, active }]` (inactive ignored; bills with next_due < date are treated as due today).
  For each active bill: `remaining = max(0, amount_cents - funded_cents)`, `daysLeft = max(1, daysBetween(date, next_due) + 1)`,
  `dailyShare = ceil(remaining / daysLeft)`.
  required = sum of dailyShare.
  If depositCents >= required: every bill gets its dailyShare; the extra pre-funds bills in next_due order (ties by amount desc, then id) up to each bill's remaining; anything left is surplus to `surplusHouseId`.
  If depositCents < required: fund bills in next_due order (same tie-break), each up to its dailyShare, until the deposit runs out.
  Returns `{ date, depositCents, requiredCents, surplusCents, shortfallCents, allocations: [{ bill_id, house_id, amount_cents, kind:'bill' }] (+ one {bill_id:null, house_id:surplusHouseId, kind:'surplus'} if surplus > 0), perBill: [{ bill_id, house_id, name, next_due, daysLeft, remainingCents, dailyShareCents, allocatedCents }], perHouse: { [house_id]: { targetCents, fundedCents, gapCents } } }`
  where perHouse targetCents = sum of dailyShare of its bills, fundedCents = allocated bill money (plus surplus for the surplus house), gapCents = max(0, target - funded of bill money).
  Sum of allocations must always equal min(depositCents, total remaining) + surplus = depositCents.
- `payDue({ bills, date })` → for every active bill with next_due <= date:
  `{ bill_id, house_id, bill_name, amount_due_cents, paid_cents: min(funded, amount), status: funded >= amount ? 'paid' : 'short', next_due: advanceDue(bill) }`.
  (Caller sets bill.funded_cents = max(0, funded - amount) → 0 normally, house envelope -= paid, next_due = new date; `once` bills become inactive.)
- `requiredToday({ bills, date })` → sum of daily shares (what to deposit today so nothing falls behind).
- `houseSummary({ houses, bills, date })` → per House: monthly total, next bill, daily share.

## API (`makecents/api/*.js`, Vercel Node functions, ESM, `export default async function handler(req, res)`)
Env vars (any of the listed names): SUPABASE_URL | NEXT_PUBLIC_SUPABASE_URL; SUPABASE_ANON_KEY | NEXT_PUBLIC_SUPABASE_ANON_KEY | SUPABASE_PUBLISHABLE_KEY | NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
SUPABASE_SERVICE_ROLE_KEY | SUPABASE_SECRET_KEY; STRIPE_SECRET_KEY (must start with sk_test_ in Phase 1 — refuse live keys); PLAID_CLIENT_ID, PLAID_SECRET, PLAID_ENV (default 'sandbox', refuse anything else in Phase 1);
ANTHROPIC_API_KEY (optional); CRON_SECRET (Vercel sets it for crons); SITE_URL optional.
Shared `api/_lib/`: `env.js`, `supabase.js` (service client + `requireUser(req)` that reads `Authorization: Bearer <supabase access token>` and returns `{ user, sb }`; `requireMember(sbAdmin, familyId, userId)`), `http.js` (json helpers, method guard, body parse), `run-day.js` (uses `../../lib/engine.js`: loads bills/houses for a family, runs planDay + payDue, writes deposit, allocations, bill updates, house envelopes, bill_payments, house_targets upsert; idempotent for auto deposits).
Routes:
- `GET /api/config` → `{ supabaseUrl, supabaseAnonKey, features: { supabase, stripe, plaid, kings } }` (booleans; never secrets).
- `POST /api/deposit` (user) `{ familyId, amountCents, date? }` → runs run-day with source 'manual', returns plan + payments.
- `POST /api/run-day` (user) `{ familyId, date? }` → pays due bills and refreshes targets without a deposit.
- `GET /api/cron-daily` (Vercel cron, header `Authorization: Bearer ${CRON_SECRET}`) → for every family with auto_deposit and daily_deposit_cents > 0 run-day source 'auto'.
- `POST /api/bot-token` (user, owner only) → creates random token, stores sha256 hex in families.bot_token_hash, returns token once.
- `GET /api/targets?date=YYYY-MM-DD` (bot: `Authorization: Bearer <bot token>`) → `{ family, date, houses: [{ num, type, target_cents, funded_cents, bot_result_cents, gap_cents }] }`.
- `POST /api/bot-results` (bot) `{ date, results: [{ house: num, amount_cents }] }` → upsert bot_result_cents (data only, no money moves).
- `POST /api/checkout` (user) `{ familyId }` → Stripe Checkout Session (mode payment, $22.00 USD, price_data inline, name "makeCENTS Home Economy (Founding Castle)", client_reference_id familyId, success_url `${origin}/economy?paid={CHECKOUT_SESSION_ID}`, cancel_url `${origin}/economy?canceled=1`), returns `{ url }`.
- `POST /api/checkout-verify` (user) `{ sessionId }` → retrieves session; if paid and client_reference_id is a family the user belongs to, upsert purchases and set families.plan='founding'.
- `POST /api/plaid-link-token` (user) `{ familyId }` → Plaid link token (products ['transactions'], optional ['liabilities'], country US, language en, client_name 'makeCENTS').
- `POST /api/plaid-exchange` (user) `{ familyId, publicToken, institutionName }` → stores access token in plaid_items.
- `GET /api/plaid-balances?familyId=` (user) → `{ accounts: [{ institution, name, mask, type, subtype, current, available, limit, iso_currency_code }] }` via accountsBalanceGet for each item (never return access tokens).
- `POST /api/kings` (user) `{ familyId, king: 'cash'|'credit'|'crypto', messages:[{role,content}] }` → Claude API (model `claude-sonnet-5-6`, max_tokens 600) with a system prompt per King plus a compact JSON summary of the family's Houses/bills/targets; 501 with friendly message if ANTHROPIC_API_KEY missing. Educational only, no buy/sell advice.
- `POST /api/lead` (public) `{ name, email, message }` → insert into leads (basic validation, honeypot field `website` must be empty).
Every route: 503 `{ error:'not_configured', missing:[...] }` when its env vars are missing.

## Frontend (lead)
- `economy.html` + `app/economy.js`: sign-in (email + password, and magic link), family creation, Houses grid with bills editor,
  daily deposit box + "Deposit now", today's split table, bot targets + token, Plaid Link (cdn.plaid.com), $22 checkout,
  Kings chat tabs. Falls back to a clear "setup pending" screen when /api/config says Supabase is not configured.
- `index.html`: "Sign in" door to /economy, $22 button → /economy?buy=1, demo form → /api/lead.

## Deploy
Preview only (Vercel deployment with target preview). Publishing to makecents.lorraenmadre.com waits for her yes.
