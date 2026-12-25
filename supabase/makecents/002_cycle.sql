-- =============================================================================
-- makeCENTS 002: money cycle plans + membership (subscription) columns.
--
-- PRACTICE DATA ONLY: cycle_plans holds the family's practice cycle (policies,
-- borrow plan, Houses with expenses and cards, income, trading targets, extra
-- destinations) as plain JSON. Nothing here places trades, borrows against a
-- policy or moves real money. The subscription columns on families record the
-- Stripe TEST-mode membership ($22 to start, then $2 a month); they are written
-- by the API with the service role only.
--
-- Requires 001_phase1.sql to have been applied first.
--
-- How to apply:
--   Supabase dashboard -> SQL Editor -> paste this whole file -> Run.
--   or: psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/makecents/002_cycle.sql
--   or: the API applies it on the first /api/config call when POSTGRES_URL_NON_POOLING
--       (or POSTGRES_URL) is set.
-- Safe to re-run: IF NOT EXISTS / CREATE OR REPLACE / drop-and-recreate throughout.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- families: membership columns (API-managed; the app cannot change them)
-- -----------------------------------------------------------------------------
alter table public.families
  add column if not exists subscription_status text
    check (subscription_status in ('active', 'past_due', 'canceled'));
alter table public.families add column if not exists stripe_customer_id text;
alter table public.families add column if not exists stripe_subscription_id text;

comment on column public.families.subscription_status    is 'Membership ($2/month after the $22 start): null, active, past_due or canceled. Written by the API (Stripe test mode).';
comment on column public.families.stripe_customer_id     is 'Stripe (test mode) customer id. Written by the API only.';
comment on column public.families.stripe_subscription_id is 'Stripe (test mode) subscription id. Written by the API only.';

-- Replace the 001 guard: everything 001 protected, plus the new columns.
-- Clients may change name, daily_deposit_cents and auto_deposit only.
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
     or new.created_at is distinct from old.created_at
     or new.subscription_status is distinct from old.subscription_status
     or new.stripe_customer_id is distinct from old.stripe_customer_id
     or new.stripe_subscription_id is distinct from old.stripe_subscription_id then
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

-- Second, separate guard for the membership columns only. Re-running
-- 001_phase1.sql by hand puts back 001's mc_families_guard (which does not know
-- these columns); this trigger keeps them protected even then.
create or replace function public.mc_families_billing_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.mc_is_trusted_role() then
    return new;
  end if;
  if new.subscription_status is distinct from old.subscription_status
     or new.stripe_customer_id is distinct from old.stripe_customer_id
     or new.stripe_subscription_id is distinct from old.stripe_subscription_id then
    raise exception 'membership fields are set by the server only'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists mc_families_billing_guard on public.families;
create trigger mc_families_billing_guard
  before update on public.families
  for each row execute function public.mc_families_billing_guard();

-- Column-level privileges stay as 001 set them (update on name,
-- daily_deposit_cents, auto_deposit only). Re-state them so a re-run after any
-- manual grant puts things back.
revoke update on public.families from authenticated;
grant update (name, daily_deposit_cents, auto_deposit) on public.families to authenticated;

-- -----------------------------------------------------------------------------
-- cycle_plans: one practice cycle per family (plain JSON, see CYCLE_PLAN.md)
-- -----------------------------------------------------------------------------
create table if not exists public.cycle_plans (
  family_id  uuid primary key references public.families (id) on delete cascade,
  state      jsonb not null,
  updated_at timestamptz default now(),
  updated_by uuid,
  constraint cycle_plans_state_object check (jsonb_typeof(state) = 'object'),
  constraint cycle_plans_state_size   check (octet_length(state::text) <= 1000000)
);

comment on table public.cycle_plans is 'Practice money cycle per family (policies, borrow plan, Houses, cards, income, trading targets, extra). Practice data only: nothing moves real money.';

-- Keep updated_at fresh; from the app, updated_by is always the signed-in user
-- and a plan cannot be moved to another family.
create or replace function public.mc_cycle_plans_touch()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  if not public.mc_is_trusted_role() then
    if tg_op = 'UPDATE' and new.family_id is distinct from old.family_id then
      raise exception 'a cycle plan cannot be moved to another family'
        using errcode = '42501';
    end if;
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists mc_cycle_plans_touch on public.cycle_plans;
create trigger mc_cycle_plans_touch
  before insert or update on public.cycle_plans
  for each row execute function public.mc_cycle_plans_touch();

-- Privileges: anon nothing; members select/insert/update (no delete).
revoke all on table public.cycle_plans from anon, authenticated;
grant all on table public.cycle_plans to service_role;
grant select, insert, update on public.cycle_plans to authenticated;

alter table public.cycle_plans enable row level security;

drop policy if exists cycle_plans_select on public.cycle_plans;
create policy cycle_plans_select on public.cycle_plans
  for select to authenticated using (public.is_family_member(family_id));

drop policy if exists cycle_plans_insert on public.cycle_plans;
create policy cycle_plans_insert on public.cycle_plans
  for insert to authenticated with check (public.is_family_member(family_id));

drop policy if exists cycle_plans_update on public.cycle_plans;
create policy cycle_plans_update on public.cycle_plans
  for update to authenticated
  using (public.is_family_member(family_id))
  with check (public.is_family_member(family_id));

-- No delete policy: a plan is removed only with its family (cascade) or by the service role.
