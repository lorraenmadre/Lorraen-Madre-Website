// One "day" of a family's Home Economy, written to Supabase.
//
// Order for a day:
//   0) Targets baseline: planDay with depositCents 0 on the bills as loaded
//      (before today's deposit funds them), so targets show the day's cost.
//   1) Deposit (if > 0): insert deposit, planDay, insert allocations, add the
//      money to bills.funded_cents and houses.envelope_cents (surplus -> House 13).
//   2) Pay what is due: payDue on the updated bills, insert bill_payments, take
//      paid money out of House envelopes, reset funded_cents, move next_due
//      (or deactivate one-time bills).
//   3) Upsert house_targets for the date for every House.
//
// LIMITATION: supabase-js (PostgREST) has no multi-statement transactions, and
// these are read-modify-write updates. Writes go in the order above so a
// failure part-way leaves an auditable trail (the deposit + allocations rows),
// but two runs for the same family at the same moment could race. Phase 1 is
// practice money only; a Postgres RPC wrapping this in one transaction is the
// Phase 2 fix. Auto deposits are idempotent via the unique index on
// deposits(family_id, deposited_on) where source = 'auto'.
import { planDay, payDue } from '../../lib/engine.js';
import { dbError } from './supabase.js';

const SURPLUS_HOUSE_NUM = 13;
const num = (v) => (v == null ? 0 : Number(v));

export async function loadFamilyEconomy(sb, familyId) {
  const [housesRes, billsRes] = await Promise.all([
    sb.from('houses').select('id, num, type, envelope_cents').eq('family_id', familyId).order('num'),
    sb
      .from('bills')
      .select('id, house_id, name, amount_cents, frequency, next_due, due_day, funded_cents, active')
      .eq('family_id', familyId)
      .eq('active', true),
  ]);
  if (housesRes.error) throw dbError(housesRes.error);
  if (billsRes.error) throw dbError(billsRes.error);
  const houses = (housesRes.data || []).map((h) => ({ ...h, envelope_cents: num(h.envelope_cents) }));
  const bills = (billsRes.data || []).map((b) => ({
    ...b,
    amount_cents: num(b.amount_cents),
    funded_cents: num(b.funded_cents),
  }));
  return { houses, bills };
}

/**
 * @param sb        service-role Supabase client
 * @param familyId  family uuid (caller has already checked membership / cron auth)
 * @param opts      { date:'YYYY-MM-DD', depositCents?:int, source?:'manual'|'auto', userId?:uuid }
 */
export async function runDay(sb, familyId, { date, depositCents = 0, source = 'manual', userId = null } = {}) {
  const { houses, bills } = await loadFamilyEconomy(sb, familyId);
  const houseById = new Map(houses.map((h) => [h.id, h]));
  const surplusHouse = houses.find((h) => h.num === SURPLUS_HOUSE_NUM) || null;
  const surplusHouseId = surplusHouse ? surplusHouse.id : null;

  // 0) Baseline targets on bills before today's funding.
  const baseline = planDay({ bills, date, depositCents: 0, surplusHouseId });
  const targetByHouse = {};
  for (const pb of baseline.perBill) {
    targetByHouse[pb.house_id] = (targetByHouse[pb.house_id] || 0) + pb.dailyShareCents;
  }

  const fundedByHouse = {}; // what this run's deposit put into each House
  const envelopeDelta = {}; // net change per House envelope
  let deposit = null;
  let plan = null;

  // 1) Deposit + split.
  if (depositCents > 0) {
    const ins = await sb
      .from('deposits')
      .insert({ family_id: familyId, amount_cents: depositCents, deposited_on: date, source, created_by: userId })
      .select('id, amount_cents, deposited_on, source')
      .single();
    if (ins.error) {
      // 23505 unique_violation: today's auto deposit already ran.
      if (source === 'auto' && ins.error.code === '23505') {
        return { familyId, date, source, skipped: true, reason: 'already_deposited' };
      }
      throw dbError(ins.error);
    }
    deposit = { ...ins.data, amount_cents: num(ins.data.amount_cents) };

    plan = planDay({ bills, date, depositCents, surplusHouseId });

    // Surplus with no House 13 would be unassignable (house_id is NOT NULL);
    // fold it back into the plan as unallocated rather than failing the deposit.
    const rows = plan.allocations
      .filter((a) => a.amount_cents > 0 && a.house_id)
      .map((a) => ({
        deposit_id: deposit.id,
        family_id: familyId,
        house_id: a.house_id,
        bill_id: a.bill_id,
        amount_cents: a.amount_cents,
        kind: a.kind,
      }));
    if (rows.length) {
      const allocRes = await sb.from('allocations').insert(rows);
      if (allocRes.error) throw dbError(allocRes.error);
    }

    const billUpdates = [];
    for (const pb of plan.perBill) {
      if (pb.allocatedCents <= 0) continue;
      const bill = bills.find((b) => b.id === pb.bill_id);
      bill.funded_cents += pb.allocatedCents;
      billUpdates.push(sb.from('bills').update({ funded_cents: bill.funded_cents }).eq('id', bill.id));
    }
    for (const r of rows) {
      fundedByHouse[r.house_id] = (fundedByHouse[r.house_id] || 0) + r.amount_cents;
      envelopeDelta[r.house_id] = (envelopeDelta[r.house_id] || 0) + r.amount_cents;
    }
    await settle(billUpdates);
  }

  // 2) Pay what is due today (on the freshly funded bills).
  const payments = payDue({ bills, date });
  if (payments.length) {
    const payRes = await sb.from('bill_payments').insert(
      payments.map((p) => ({
        family_id: familyId,
        bill_id: p.bill_id,
        house_id: p.house_id,
        bill_name: p.bill_name,
        amount_due_cents: p.amount_due_cents,
        paid_cents: p.paid_cents,
        paid_on: date,
        status: p.status,
      })),
    );
    if (payRes.error) throw dbError(payRes.error);

    const billUpdates = [];
    for (const p of payments) {
      const bill = bills.find((b) => b.id === p.bill_id);
      const patch = { funded_cents: Math.max(0, bill.funded_cents - p.amount_due_cents) };
      if (p.next_due && bill.frequency !== 'once') patch.next_due = p.next_due;
      else patch.active = false; // next_due is NOT NULL, so one-time bills keep theirs
      Object.assign(bill, patch);
      billUpdates.push(sb.from('bills').update(patch).eq('id', bill.id));
      envelopeDelta[p.house_id] = (envelopeDelta[p.house_id] || 0) - p.paid_cents;
    }
    await settle(billUpdates);
  }

  // Envelopes: one update per touched House.
  const houseUpdates = [];
  for (const [houseId, delta] of Object.entries(envelopeDelta)) {
    const h = houseById.get(houseId);
    if (!h || delta === 0) continue;
    h.envelope_cents = Math.max(0, h.envelope_cents + delta);
    houseUpdates.push(sb.from('houses').update({ envelope_cents: h.envelope_cents }).eq('id', houseId));
  }
  await settle(houseUpdates);

  // 3) Targets for the date, every House.
  const existingRes = await sb
    .from('house_targets')
    .select('house_id, target_cents, funded_cents, bot_result_cents')
    .eq('family_id', familyId)
    .eq('on_date', date);
  if (existingRes.error) throw dbError(existingRes.error);
  const existing = new Map((existingRes.data || []).map((r) => [r.house_id, r]));
  const now = new Date().toISOString();
  const targetRows = houses.map((h) => {
    const prev = existing.get(h.id);
    const computed = targetByHouse[h.id] || 0;
    // A later run the same day sees bills already funded or paid earlier that
    // day, so its computed target is smaller; keep the larger (the day's cost).
    const target = prev ? Math.max(num(prev.target_cents), computed) : computed;
    return {
      family_id: familyId,
      house_id: h.id,
      on_date: date,
      target_cents: target,
      funded_cents: num(prev?.funded_cents) + (fundedByHouse[h.id] || 0),
      bot_result_cents: num(prev?.bot_result_cents),
      updated_at: now,
    };
  });
  if (targetRows.length) {
    const up = await sb.from('house_targets').upsert(targetRows, { onConflict: 'family_id,house_id,on_date' });
    if (up.error) throw dbError(up.error);
  }

  return {
    familyId,
    date,
    source,
    skipped: false,
    deposit,
    plan,
    requiredCents: baseline.requiredCents,
    payments,
    houses: houses.map((h) => {
      const t = targetRows.find((r) => r.house_id === h.id);
      return {
        house_id: h.id,
        num: h.num,
        type: h.type,
        envelope_cents: h.envelope_cents,
        target_cents: t.target_cents,
        funded_cents: t.funded_cents,
        bot_result_cents: t.bot_result_cents,
        gap_cents: Math.max(0, t.target_cents - t.funded_cents),
      };
    }),
  };
}

async function settle(promises) {
  const results = await Promise.all(promises);
  const failed = results.find((r) => r && r.error);
  if (failed) throw dbError(failed.error);
}
