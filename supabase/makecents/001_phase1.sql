-- =============================================================================
-- makeCENTS Phase 1 schema (Home Economy: Houses, bills, practice deposits,
-- bot targets, Stripe test purchases, Plaid sandbox items, leads).
--
-- PRACTICE MONEY ONLY: nothing in this schema moves real money. Deposits,
-- allocations, envelopes and bill payments are bookkeeping rows written by the
-- API (service role) from the engine's plan.
--
-- How to apply:
--   Supabase dashboard -> SQL Editor -> paste this whole file -> Run.
--   or: psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/makecents/001_phase1.sql
--   or: copy it to supabase/migrations/<timestamp>_makecents_phase1.sql and `supabase db push`.
-- Safe to re-run: tables/indexes use IF NOT EXISTS, functions are CREATE OR
-- REPLACE, policies/triggers are dropped and recreated, seeds upsert.
-- (Re-running does not alter columns of tables that already exist.)
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- Helper: is the current database role a trusted one (service_role, postgres,
-- or a security definer function owned by one)? Browser clients always run as
-- `anon` or `authenticated`. Uses current_user, which a client cannot spoof by
-- setting JWT claim settings.
-- -----------------------------------------------------------------------------
create or replace function public.mc_is_trusted_role()
returns boolean
language sql
stable
set search_path = public
as $$
  select current_user not in ('anon', 'authenticated');
$$;

-- -----------------------------------------------------------------------------
-- Tables
-- -----------------------------------------------------------------------------

create table if not exists public.house_templates (
  num     int  primary key check (num between 1 and 13),
  type    text not null,
  purpose text
);

create table if not exists public.families (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null,
  owner               uuid not null references auth.users (id),
  plan                text not null default 'free' check (plan in ('free', 'founding')),
  daily_deposit_cents bigint not null default 0 check (daily_deposit_cents >= 0),
  auto_deposit        boolean not null default false,
  bot_token_hash      text,
  created_at          timestamptz default now()
);

create table if not exists public.family_members (
  family_id uuid not null references public.families (id) on delete cascade,
  user_id   uuid not null references auth.users (id) on delete cascade,
  role      text not null default 'member' check (role in ('owner', 'member')),
  primary key (family_id, user_id)
);

create table if not exists public.houses (
  id             uuid primary key default gen_random_uuid(),
  family_id      uuid not null references public.families (id) on delete cascade,
  num            int  not null check (num between 1 and 13),
  type           text not null,
  purpose        text,
  envelope_cents bigint not null default 0,
  unique (family_id, num)
);

create table if not exists public.bills (
  id           uuid primary key default gen_random_uuid(),
  family_id    uuid not null references public.families (id) on delete cascade,
  house_id     uuid not null references public.houses (id) on delete cascade,
  name         text not null,
  amount_cents bigint not null check (amount_cents > 0),
  frequency    text not null default 'monthly'
               check (frequency in ('weekly', 'biweekly', 'monthly', 'yearly', 'once')),
  next_due     date not null,
  due_day      int check (due_day between 1 and 31),  -- anchor day for monthly/yearly bills (keeps Jan 31 -> Feb 28 -> Mar 31)
  pays_with    text,
  autopay      boolean not null default false,
  funded_cents bigint not null default 0,
  active       boolean not null default true,
  created_at   timestamptz default now()
);

create table if not exists public.deposits (
  id           uuid primary key default gen_random_uuid(),
  family_id    uuid not null references public.families (id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  deposited_on date not null,
  source       text not null default 'manual' check (source in ('manual', 'auto')),
  created_by   uuid,
  created_at   timestamptz default now()
);

create table if not exists public.allocations (
  id           uuid primary key default gen_random_uuid(),
  deposit_id   uuid not null references public.deposits (id) on delete cascade,
  family_id    uuid not null references public.families (id) on delete cascade,
  house_id     uuid not null references public.houses (id) on delete cascade,
  bill_id      uuid references public.bills (id) on delete set null,
  amount_cents bigint not null,
  kind         text not null check (kind in ('bill', 'surplus'))
);

create table if not exists public.bill_payments (
  id               uuid primary key default gen_random_uuid(),
  family_id        uuid not null references public.families (id) on delete cascade,
  bill_id          uuid references public.bills (id) on delete set null,
  house_id         uuid references public.houses (id) on delete set null,
  bill_name        text,
  amount_due_cents bigint,
  paid_cents       bigint not null,
  paid_on          date not null,
  status           text check (status in ('paid', 'short')),
  created_at       timestamptz default now()
);

create table if not exists public.house_targets (
  family_id        uuid not null references public.families (id) on delete cascade,
  house_id         uuid not null references public.houses (id) on delete cascade,
  on_date          date not null,
  target_cents     bigint not null default 0,
  funded_cents     bigint not null default 0,
  bot_result_cents bigint not null default 0,
  updated_at       timestamptz default now(),
  primary key (family_id, house_id, on_date)
);

create table if not exists public.plaid_items (
  id               uuid primary key default gen_random_uuid(),
  family_id        uuid not null references public.families (id) on delete cascade,
  item_id          text unique not null,
  access_token     text not null,
  institution_name text,
  created_at       timestamptz default now()
);

create table if not exists public.purchases (
  id                uuid primary key default gen_random_uuid(),
  family_id         uuid references public.families (id) on delete set null,
  user_id           uuid,
  stripe_session_id text unique not null,
  amount_cents      bigint,
  status            text,
  created_at        timestamptz default now()
);

create table if not exists public.leads (
  id         uuid primary key default gen_random_uuid(),
  name       text,
  email      text not null,
  message    text,
  source     text default 'makecents',
  created_at timestamptz default now()
);

-- -----------------------------------------------------------------------------
-- Comments
-- -----------------------------------------------------------------------------
comment on table public.house_templates is 'The 12 Houses + Bull 13 (Economy line). Copied into houses by create_family().';
comment on table public.families        is 'One Home Economy per family. Phase 1: practice money only, no real money moves.';
comment on table public.family_members  is 'Who can see a family''s Home Economy. Rows are written by create_family() / service role.';
comment on table public.houses          is 'A family''s 13 Houses. envelope_cents is a practice-money balance kept by the API, not a real account.';
comment on table public.bills           is 'Bills per House. funded_cents is practice money set aside by the daily split (API-managed).';
comment on table public.deposits        is 'Practice deposits (manual or daily auto). Phase 1: no real money is deposited or moved.';
comment on table public.allocations     is 'How each practice deposit was split across bills/Houses by the engine. Written by the API only.';
comment on table public.bill_payments   is 'Practice bill payments recorded on due dates. No real payment is made in Phase 1.';
comment on table public.house_targets   is 'Daily target per House for the family''s trading bots, plus bot-reported results. Data only.';
comment on table public.plaid_items     is 'Plaid sandbox items (read-only balances). Service role only; access tokens never reach clients.';
comment on table public.purchases       is '$22 Founding Castle checkouts (Stripe test mode in Phase 1). Written by the API.';
comment on table public.leads           is 'Demo form submissions. Service role only.';

-- -----------------------------------------------------------------------------
-- Indexes
-- -----------------------------------------------------------------------------
create index if not exists families_owner_idx          on public.families (owner);
create index if not exists family_members_user_idx     on public.family_members (user_id);
alter table public.bills add column if not exists due_day int check (due_day between 1 and 31);
create index if not exists bills_family_next_due_idx   on public.bills (family_id, next_due);
create index if not exists bills_house_idx             on public.bills (house_id);
create index if not exists deposits_family_date_idx    on public.deposits (family_id, deposited_on);
create unique index if not exists deposits_one_auto_per_day
  on public.deposits (family_id, deposited_on) where source = 'auto';
create index if not exists allocations_deposit_idx     on public.allocations (deposit_id);
create index if not exists allocations_family_idx      on public.allocations (family_id);
create index if not exists allocations_house_idx       on public.allocations (house_id);
create index if not exists allocations_bill_idx        on public.allocations (bill_id);
create index if not exists bill_payments_family_idx    on public.bill_payments (family_id, paid_on);
create index if not exists bill_payments_bill_idx      on public.bill_payments (bill_id);
create index if not exists bill_payments_house_idx     on public.bill_payments (house_id);
create index if not exists house_targets_house_idx     on public.house_targets (house_id);
create index if not exists plaid_items_family_idx      on public.plaid_items (family_id);
create index if not exists purchases_family_idx        on public.purchases (family_id);
create index if not exists purchases_user_idx          on public.purchases (user_id);

-- -----------------------------------------------------------------------------
-- Seed: house templates (upsert so edits here apply on re-run)
-- -----------------------------------------------------------------------------
insert into public.house_templates (num, type, purpose) values
  (1,  'Family Business',         'Income, work and the family enterprise'),
  (2,  'Treasury',                'Cash on hand, savings and reserves'),
  (3,  'Telecom',                 'Phones, internet and communication'),
  (4,  'Real Estate',             'Home, rent or mortgage and property'),
  (5,  'Operations',              'Utilities, groceries and daily running costs'),
  (6,  'Health Department',       'Health, wellness and care'),
  (7,  'Partnerships',            'Shared obligations, partners and agreements'),
  (8,  'Insurance',               'Policies and protection'),
  (9,  'Education & Travel',      'School, learning and family travel'),
  (10, 'Media & Reputation',      'Subscriptions, media and brand'),
  (11, 'Foundation',              'Giving, ministry and community'),
  (12, 'Dreams & Products',       'Dreams, projects and new products'),
  (13, 'Bull 13 · Economy line',  'The economy line: surplus, credit and crypto targets')
on conflict (num) do update
  set type = excluded.type,
      purpose = excluded.purpose;

-- -----------------------------------------------------------------------------
-- Helper: membership check used by every policy
-- -----------------------------------------------------------------------------
create or replace function public.is_family_member(fid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
     and exists (
       select 1 from public.family_members m
       where m.family_id = fid and m.user_id = auth.uid()
     );
$$;

revoke all on function public.is_family_member(uuid) from public, anon;
grant execute on function public.is_family_member(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- RPC: create_family(p_name) -> family id
-- -----------------------------------------------------------------------------
create or replace function public.create_family(p_name text)
returns uuid
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_fid uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  -- serialize concurrent calls by the same user
  perform pg_advisory_xact_lock(hashtextextended('makecents.create_family:' || v_uid::text, 0));

  select f.id into v_fid
  from public.families f
  where f.owner = v_uid
  order by f.created_at, f.id
  limit 1;

  if v_fid is not null then
    return v_fid;
  end if;

  insert into public.families (name, owner)
  values (coalesce(nullif(btrim(p_name), ''), 'My Home Economy'), v_uid)
  returning id into v_fid;

  insert into public.family_members (family_id, user_id, role)
  values (v_fid, v_uid, 'owner');

  insert into public.houses (family_id, num, type, purpose)
  select v_fid, t.num, t.type, t.purpose
  from public.house_templates t
  order by t.num;

  return v_fid;
end;
$$;

revoke all on function public.create_family(text) from public, anon;
grant execute on function public.create_family(text) to authenticated, service_role;

revoke all on function public.mc_is_trusted_role() from public, anon;
grant execute on function public.mc_is_trusted_role() to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Guard triggers (clients may only change the columns the plan allows)
-- -----------------------------------------------------------------------------

-- families: clients may change name, daily_deposit_cents, auto_deposit only.
create or replace function public.mc_families_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.mc_is_trusted_role() then
    return new;
  end if;
  if new.id is distinct from old.id
     or new.owner is distinct from old.owner
     or new.plan is distinct from old.plan
     or new.bot_token_hash is distinct from old.bot_token_hash
     or new.created_at is distinct from old.created_at then
    raise exception 'only name, daily_deposit_cents and auto_deposit can be changed from the app'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists mc_families_guard on public.families;
create trigger mc_families_guard
  before update on public.families
  for each row execute function public.mc_families_guard();

-- houses: clients may change type and purpose only.
create or replace function public.mc_houses_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.mc_is_trusted_role() then
    return new;
  end if;
  if new.id is distinct from old.id
     or new.family_id is distinct from old.family_id
     or new.num is distinct from old.num
     or new.envelope_cents is distinct from old.envelope_cents then
    raise exception 'only type and purpose of a House can be changed from the app'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists mc_houses_guard on public.houses;
create trigger mc_houses_guard
  before update on public.houses
  for each row execute function public.mc_houses_guard();

-- bills: funded_cents is practice money managed by the API. New bills from the
-- app start at 0; the app cannot change funded_cents or move a bill to another family.
create or replace function public.mc_bills_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.mc_is_trusted_role() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.funded_cents := 0;
    return new;
  end if;
  if new.id is distinct from old.id
     or new.family_id is distinct from old.family_id
     or new.funded_cents is distinct from old.funded_cents then
    raise exception 'funded_cents and family_id of a bill cannot be changed from the app'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists mc_bills_guard on public.bills;
create trigger mc_bills_guard
  before insert or update on public.bills
  for each row execute function public.mc_bills_guard();

-- house_targets: keep updated_at fresh.
create or replace function public.mc_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists mc_house_targets_touch on public.house_targets;
create trigger mc_house_targets_touch
  before update on public.house_targets
  for each row execute function public.mc_touch_updated_at();

-- -----------------------------------------------------------------------------
-- Table privileges (defense in depth on top of RLS)
-- anon gets nothing; authenticated gets only what the policies below allow.
-- -----------------------------------------------------------------------------
revoke all on table
  public.house_templates, public.families, public.family_members, public.houses,
  public.bills, public.deposits, public.allocations, public.bill_payments,
  public.house_targets, public.plaid_items, public.purchases, public.leads
from anon, authenticated;

grant all on table
  public.house_templates, public.families, public.family_members, public.houses,
  public.bills, public.deposits, public.allocations, public.bill_payments,
  public.house_targets, public.plaid_items, public.purchases, public.leads
to service_role;

grant select on public.house_templates to authenticated;
grant select on public.families to authenticated;
grant update (name, daily_deposit_cents, auto_deposit) on public.families to authenticated;
grant select on public.family_members to authenticated;
grant select on public.houses to authenticated;
grant update (type, purpose) on public.houses to authenticated;
grant select, insert, update, delete on public.bills to authenticated;
grant select on public.deposits, public.allocations, public.bill_payments,
                public.house_targets, public.purchases to authenticated;
-- plaid_items, leads: no client privileges at all.

-- -----------------------------------------------------------------------------
-- Row level security
-- -----------------------------------------------------------------------------
alter table public.house_templates enable row level security;
alter table public.families        enable row level security;
alter table public.family_members  enable row level security;
alter table public.houses          enable row level security;
alter table public.bills           enable row level security;
alter table public.deposits        enable row level security;
alter table public.allocations     enable row level security;
alter table public.bill_payments   enable row level security;
alter table public.house_targets   enable row level security;
alter table public.plaid_items     enable row level security;
alter table public.purchases       enable row level security;
alter table public.leads           enable row level security;

-- house_templates: readable by any signed-in user
drop policy if exists house_templates_select on public.house_templates;
create policy house_templates_select on public.house_templates
  for select to authenticated using (true);

-- families
drop policy if exists families_select on public.families;
create policy families_select on public.families
  for select to authenticated using (public.is_family_member(id));

drop policy if exists families_update on public.families;
create policy families_update on public.families
  for update to authenticated
  using (public.is_family_member(id))
  with check (public.is_family_member(id));

-- family_members
drop policy if exists family_members_select on public.family_members;
create policy family_members_select on public.family_members
  for select to authenticated using (public.is_family_member(family_id));

-- houses (insert/delete only via create_family / service role)
drop policy if exists houses_select on public.houses;
create policy houses_select on public.houses
  for select to authenticated using (public.is_family_member(family_id));

drop policy if exists houses_update on public.houses;
create policy houses_update on public.houses
  for update to authenticated
  using (public.is_family_member(family_id))
  with check (public.is_family_member(family_id));

-- bills: full CRUD by members; the House must belong to the same family
drop policy if exists bills_select on public.bills;
create policy bills_select on public.bills
  for select to authenticated using (public.is_family_member(family_id));

drop policy if exists bills_insert on public.bills;
create policy bills_insert on public.bills
  for insert to authenticated
  with check (
    public.is_family_member(family_id)
    and exists (select 1 from public.houses h
                where h.id = bills.house_id and h.family_id = bills.family_id)
  );

drop policy if exists bills_update on public.bills;
create policy bills_update on public.bills
  for update to authenticated
  using (public.is_family_member(family_id))
  with check (
    public.is_family_member(family_id)
    and exists (select 1 from public.houses h
                where h.id = bills.house_id and h.family_id = bills.family_id)
  );

drop policy if exists bills_delete on public.bills;
create policy bills_delete on public.bills
  for delete to authenticated using (public.is_family_member(family_id));

-- read-only for members (writes come from the API with the service role)
drop policy if exists deposits_select on public.deposits;
create policy deposits_select on public.deposits
  for select to authenticated using (public.is_family_member(family_id));

drop policy if exists allocations_select on public.allocations;
create policy allocations_select on public.allocations
  for select to authenticated using (public.is_family_member(family_id));

drop policy if exists bill_payments_select on public.bill_payments;
create policy bill_payments_select on public.bill_payments
  for select to authenticated using (public.is_family_member(family_id));

drop policy if exists house_targets_select on public.house_targets;
create policy house_targets_select on public.house_targets
  for select to authenticated using (public.is_family_member(family_id));

drop policy if exists purchases_select on public.purchases;
create policy purchases_select on public.purchases
  for select to authenticated
  using (family_id is not null and public.is_family_member(family_id));

-- plaid_items, leads: RLS on, no client policies (service role only).
