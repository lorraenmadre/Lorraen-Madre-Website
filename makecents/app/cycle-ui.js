// makeCENTS · The money cycle screen (practice numbers only).
// mountCycle(rootEl, { engine, storage, mode }) renders the seven steps of the cycle:
// 1 Where you are · 2 Fund the policy · 3 Borrow · 4 Fill the account ·
// 5 Houses pay by card · 6 Profits pay the cards · 7 Extra moves up
//
// This file imports nothing: the engine (makecents/lib/cycle.js API) and the storage adapter
// ({ load(): Promise<state|null>, save(state): Promise<void> }) are passed in, so the same file can be
// inlined into a single-page artifact. Nothing here places trades or moves real money.

export const STEP_NAMES = [
  'Where you are',
  'Fund the policy',
  'Borrow',
  'Fill the account',
  'Houses pay by card',
  'Profits pay the cards',
  'Extra moves up',
];

const STEP_TEXT = [
  'Before a wish can come true you have to know what is true today: what is in the account, what you owe on your cards, what comes in and goes out, and where you want to be.',
  'Each month you pay the policy premium plus a little extra (overfunding), and most of that money becomes cash value inside the policy that you can borrow against later.',
  'Once the policy has cash value you borrow part of it at a known interest rate, so the money works for your family while the policy keeps growing.',
  'Your lump sum and every paycheck land in one family account, so you can see the whole pool before anything is spent.',
  'Every bill belongs to one of your 12 Houses, and each House pays its own bills with its own card, so you always know which part of life is spending what.',
  'Trading profits are meant to pay off the cards, so the bills get covered without draining the account; the big number is what trading has to make each day.',
  'Whatever profit is left once the cards are covered moves up to where it can keep multiplying, like investments or a reserve.',
];

const SAVE_DEBOUNCE_MS = 800;
const DERIVED_DEBOUNCE_MS = 150;
const TICK_MS = 60 * 1000;

const EXPENSE_FREQ = [['monthly', 'Monthly'], ['weekly', 'Weekly'], ['yearly', 'Yearly'], ['once', 'One time']];
const INCOME_FREQ = [['monthly', 'Monthly'], ['biweekly', 'Every 2 weeks'], ['weekly', 'Weekly'], ['once', 'One time']];

// ---------- small helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const sumVals = (v) => (v && typeof v === 'object' ? Object.values(v).reduce((a, b) => a + num(b), 0) : num(v));

function money(cents, { whole = false } = {}) {
  const c = Math.round(num(cents));
  const v = Math.abs(c) / 100;
  const showCents = !whole && c % 100 !== 0;
  const s = v.toLocaleString('en-US', { minimumFractionDigits: showCents ? 2 : 0, maximumFractionDigits: showCents ? 2 : 0 });
  return (c < 0 ? '−' : '') + '$' + s;
}
const pct = (f) => (Math.round(num(f) * 1000) / 10) + '%';

function fmtDate(iso, opts = { weekday: 'short', month: 'short', day: 'numeric' }) {
  if (!iso) return '';
  const d = new Date(String(iso) + 'T12:00:00');
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString('en-US', opts);
}
function todayISO() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function newId(prefix) {
  const r = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return prefix + '_' + r;
}
const clone = (o) => JSON.parse(JSON.stringify(o));

function splitPath(path) { return String(path).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean); }
const normPath = (path) => splitPath(path).join('.');
function getAt(obj, path) {
  return splitPath(path).reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
function setAt(obj, path, value) {
  const keys = splitPath(path);
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    if (o[k] == null || typeof o[k] !== 'object') o[k] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    o = o[k];
  }
  if (value === undefined) delete o[keys[keys.length - 1]];
  else o[keys[keys.length - 1]] = value;
}

// Fill in anything missing so the editors never crash on a partial state. Existing values are kept.
function ensureShape(s, engine) {
  if (!s || typeof s !== 'object') return s;
  s.account = s.account && typeof s.account === 'object' ? s.account : { name: 'Family account', balanceCents: 0 };
  if (!Array.isArray(s.policies)) s.policies = [];
  if (!s.policies.length) s.borrowPlan = null;
  else if (!s.borrowPlan || typeof s.borrowPlan !== 'object') s.borrowPlan = { policyId: s.policies[0].id, amountCents: 0, day: 1 };
  if (!Array.isArray(s.income)) s.income = [];
  if (!Array.isArray(s.extra)) s.extra = [];
  if (!s.trading || typeof s.trading !== 'object') s.trading = { mode: 'target', targetPct: 1, manual: {} };
  if (!s.trading.manual || typeof s.trading.manual !== 'object') s.trading.manual = {};
  if (s.trading.mode !== 'manual') s.trading.mode = 'target';
  if (!s.goals || typeof s.goals !== 'object') s.goals = {};
  if (s.loanPaydownPct == null) s.loanPaydownPct = 0;
  if (!Array.isArray(s.houses) || s.houses.length === 0) {
    let fallback = null;
    try { fallback = engine.defaultState(s.startDate || todayISO()).houses; } catch { /* engine not ready */ }
    s.houses = Array.isArray(fallback) ? fallback : Array.from({ length: 12 }, (_, i) => ({ num: i + 1, name: 'House ' + (i + 1), card: null, expenses: [] }));
  }
  s.houses.forEach((h, i) => { if (h.num == null) h.num = i + 1; if (!Array.isArray(h.expenses)) h.expenses = []; if (h.card === undefined) h.card = null; });
  return s;
}

// ---------- field markup ----------
function fmtField(type, value) {
  if (value == null || value === '') return '';
  switch (type) {
    case 'money': { const c = Math.round(num(value)); return c % 100 ? (c / 100).toFixed(2) : String(c / 100); }
    case 'pct': return String(Math.round(num(value) * 1000) / 10);
    default: return String(value);
  }
}

// opts: { path, label, type, value, min, max, step, optional, choices, hint, cls }
function field(o) {
  const id = 'mcf-' + normPath(o.path).replace(/[^a-zA-Z0-9]/g, '-');
  const t = o.type || 'text';
  const common = `id="${esc(id)}" data-path="${esc(normPath(o.path))}" data-type="${esc(t)}"${o.optional ? ' data-optional="1"' : ''} aria-describedby="${esc(id)}-err"`;
  let input;
  if (t === 'select') {
    input = `<select ${common}>${(o.choices || []).map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(o.value ?? '') ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  } else if (t === 'money') {
    input = `<span class="mc-money-in"><span aria-hidden="true">$</span><input ${common} type="text" inputmode="decimal" autocomplete="off" value="${esc(fmtField(t, o.value))}" placeholder="0"></span>`;
  } else if (t === 'pct' || t === 'apr') {
    input = `<span class="mc-pct-in"><input ${common} type="number" inputmode="decimal" min="${esc(o.min ?? 0)}" max="${esc(o.max ?? 100)}" step="${esc(o.step ?? 'any')}" value="${esc(fmtField(t, o.value))}"><span aria-hidden="true">%</span></span>`;
  } else if (t === 'day' || t === 'int') {
    input = `<input ${common} type="number" inputmode="numeric" min="${esc(o.min ?? (t === 'day' ? 1 : 0))}" max="${esc(o.max ?? (t === 'day' ? 31 : ''))}" step="1" value="${esc(fmtField(t, o.value))}">`;
  } else if (t === 'date') {
    input = `<input ${common} type="date" value="${esc(fmtField(t, o.value))}">`;
  } else {
    input = `<input ${common} type="text" autocomplete="off" value="${esc(fmtField(t, o.value))}"${o.placeholder ? ` placeholder="${esc(o.placeholder)}"` : ''}>`;
  }
  return `<div class="mc-f${o.cls ? ' ' + esc(o.cls) : ''}"><label for="${esc(id)}">${esc(o.label)}</label>${input}${o.hint ? `<span class="mc-hint">${esc(o.hint)}</span>` : ''}<span class="mc-err" id="${esc(id)}-err" data-err-for="${esc(normPath(o.path))}" role="alert"></span></div>`;
}

function parseField(el) {
  const t = el.dataset.type;
  const raw = el.value;
  const optional = el.dataset.optional === '1';
  const blank = String(raw).trim() === '';
  switch (t) {
    case 'money': {
      if (blank) return optional ? { value: undefined } : { value: 0 };
      const n = Number(String(raw).replace(/[$,\s]/g, ''));
      if (!Number.isFinite(n)) return { error: 'Enter an amount like 1250 or 1,250.50' };
      if (n < 0) return { error: 'Use a number of zero or more' };
      return { value: Math.round(n * 100) };
    }
    case 'pct': {
      if (blank) return { value: 0 };
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > num(el.max, 100)) return { error: `Enter a percent from 0 to ${num(el.max, 100)}` };
      return { value: Math.round(n * 10) / 1000 };
    }
    case 'apr': {
      if (blank) return { value: 0 };
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 100) return { error: 'Enter a yearly rate from 0 to 100' };
      return { value: n };
    }
    case 'day': {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 31) return { error: 'Pick a day from 1 to 31' };
      return { value: n };
    }
    case 'int': {
      if (blank) return { value: 0 };
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0) return { error: 'Enter a whole number' };
      return { value: n };
    }
    case 'date':
      if (blank) return optional ? { value: null } : { error: 'Pick a date' };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { error: 'Pick a date' };
      return { value: raw };
    case 'slider':
      return { value: Math.round(num(raw) * 10) / 1000 };
    default:
      return { value: String(raw) };
  }
}

const badge = (practice) => (practice ? '<span class="mc-badge" title="These are practice numbers until real accounts are linked">Practice numbers</span>' : '');
const stepTag = (step) => { const n = num(step); return n >= 1 && n <= 7 ? `<span class="mc-tag mc-s${n}">${n} · ${esc(STEP_NAMES[n - 1])}</span>` : ''; };

function eventTone(ev) {
  const k = String(ev.kind || '').toLowerCase();
  if (/shortfall|interest|expense|charge|premium|overfund/.test(k)) return 'out';
  if (/income|profit|borrow/.test(k)) return 'in';
  return '';
}

// =====================================================================================
export async function mountCycle(rootEl, { engine, storage, mode = 'site', showPolicies = false, qualifiedPathUrl = '' } = {}) {
  // Policies and policy loans are a separate path for people who qualify (Dec 25 decision), so steps 2 and 3
  // are hidden unless showPolicies is true. Visible steps are numbered 1..n in order.
  const VISIBLE = showPolicies ? [1, 2, 3, 4, 5, 6, 7] : [1, 4, 5, 6, 7];
  const shownNum = (engineStep) => VISIBLE.indexOf(engineStep) + 1;
  const tagFor = (step) => { const n = num(step); const d = shownNum(n); return d > 0 ? `<span class="mc-tag mc-s${n}">${d} · ${esc(STEP_NAMES[n - 1])}</span>` : ''; };
  if (!rootEl) throw new Error('mountCycle needs a root element');
  if (!engine) throw new Error('mountCycle needs the cycle engine');
  const store = storage || { load: async () => null, save: async () => {} };

  rootEl.classList.add('mc-cycle');
  rootEl.dataset.mode = String(mode);
  rootEl.innerHTML = '<p class="mc-loading">Opening your money cycle…</p>';

  let state = null;
  let loadedFromStore = false;
  try {
    state = await store.load();
    loadedFromStore = !!state;
  } catch (e) {
    state = null;
  }
  if (!state) state = engine.defaultState(todayISO());
  ensureShape(state, engine);

  let openHouse = null;           // index into state.houses
  let saveTimer = null, derivedTimer = null, tickTimer = null;
  let savePending = false, saving = false, saveAgain = false;
  let destroyed = false;
  const localErrors = {};         // path -> message (parse errors the engine never saw)
  let engineErrors = [];          // from engine.validate

  // ---------- skeleton ----------
  rootEl.innerHTML = `
    <div class="mc-strip" role="region" aria-label="Where you are right now">
      <div class="mc-strip-top">
        <span class="mc-strip-title">Where you are</span>
        <span class="mc-strip-badge" data-slot="strip-badge"></span>
        <span class="mc-save" data-slot="save" role="status" aria-live="polite"></span>
      </div>
      <div class="mc-strip-figs" data-slot="strip-figs"></div>
      <div class="mc-strip-goals" data-slot="strip-goals"></div>
    </div>

    <section class="mc-meter mc-card" aria-labelledby="mc-meter-h">
      <div class="mc-head"><h2 id="mc-meter-h">Every hour</h2><span data-slot="meter-badge"></span></div>
      <div data-slot="meter"></div>
    </section>

    <div class="mc-errors" data-slot="errors" role="alert" hidden></div>

    <ol class="mc-steps">
      ${STEP_NAMES.map((name, i) => `
      <li class="mc-step mc-card" id="mc-step-${i + 1}"${shownNum(i + 1) ? '' : ' hidden'}>
        <section aria-labelledby="mc-step-${i + 1}-h">
          <div class="mc-head"><h2 id="mc-step-${i + 1}-h"><span class="mc-stepnum" aria-hidden="true">${shownNum(i + 1) || ''}</span><span class="mc-vh">Step ${shownNum(i + 1)}: </span>${esc(name)}</h2></div>
          <p class="mc-explain">${esc(STEP_TEXT[i])}</p>
          <div class="mc-step-body" data-step="${i + 1}"></div>
        </section>
      </li>`).join('')}
    </ol>

    <section class="mc-timeline mc-card" aria-labelledby="mc-tl-h">
      <div class="mc-head"><h2 id="mc-tl-h">Next 30 days</h2><span data-slot="tl-badge"></span></div>
      <p class="mc-explain">Here is what the cycle does day by day with the numbers above, each line tagged with its step.</p>
      <div data-slot="timeline"></div>
    </section>

    <section class="mc-scen mc-card" aria-labelledby="mc-sc-h">
      <div class="mc-head"><h2 id="mc-sc-h">If profits fall short</h2><span data-slot="sc-badge"></span></div>
      <p class="mc-explain">Trading will not always hit its target, so here is what the next 30 days look like at full, half and zero profits.</p>
      <div data-slot="scenarios"></div>
    </section>

    <p class="mc-foot">Practice numbers only. Nothing on this screen places trades, borrows, or moves real money.</p>
  `;

  const $ = (sel) => rootEl.querySelector(sel);
  const slot = (name) => rootEl.querySelector(`[data-slot="${name}"]`);
  const body = (n) => rootEl.querySelector(`.mc-step-body[data-step="${n}"]`);
  const isPractice = () => state.practice !== false;

  // ---------- safe engine calls ----------
  function tryCall(fn, fallback) {
    try { return fn(); } catch (e) { if (typeof console !== 'undefined') console.warn('[cycle]', e); return fallback; }
  }

  // ---------- step editors ----------
  function renderStep1() {
    const g = state.goals || {};
    body(1).innerHTML = `
      <div class="mc-summary" data-slot="s1-summary"></div>
      <h3 class="mc-sub">Where you're going</h3>
      <div class="mc-fields">
        ${field({ path: 'goals.monthlyPassiveIncomeCents', label: 'Passive income goal (per month)', type: 'money', value: g.monthlyPassiveIncomeCents, optional: true })}
        ${field({ path: 'goals.investmentsCents', label: 'Investments goal', type: 'money', value: g.investmentsCents, optional: true })}
        ${field({ path: 'goals.debtFreeBy', label: 'Debt free by', type: 'date', value: g.debtFreeBy, optional: true })}
        ${field({ path: 'startDate', label: 'The cycle starts on', type: 'date', value: state.startDate })}
      </div>
      ${showPolicies ? '' : `<div class="mc-qualified"><h3 class="mc-sub">The private banking path</h3>
        <p class="mc-hint">Business owners, real estate investors and high earners with money set aside can fund this account from a whole life policy loan, the infinite banking way. That path starts with a call, and once it is set up the loan simply lands here in Fill the account.</p>
        ${qualifiedPathUrl && /^https:\/\//.test(qualifiedPathUrl) ? `<a class="mc-btn" href="${esc(qualifiedPathUrl)}" target="_blank" rel="noopener">See if you qualify</a>` : ''}</div>`}`;
  }

  function policyChoices() {
    return state.policies.length
      ? state.policies.map((p, i) => [p.id, p.name || `Policy ${i + 1}`])
      : [['', 'Add a policy in step 2 first']];
  }

  function renderStep2() {
    body(2).innerHTML = `
      <div class="mc-list">
        ${state.policies.map((p, i) => `
        <fieldset class="mc-item">
          <legend>${esc(p.name || `Policy ${i + 1}`)}</legend>
          <div class="mc-fields">
            ${field({ path: `policies.${i}.name`, label: 'Policy name', value: p.name, placeholder: 'Whole life policy' })}
            ${field({ path: `policies.${i}.carrier`, label: 'Insurance company', value: p.carrier })}
            ${field({ path: `policies.${i}.monthlyPremiumCents`, label: 'Monthly premium', type: 'money', value: p.monthlyPremiumCents })}
            ${field({ path: `policies.${i}.monthlyOverfundCents`, label: 'Monthly overfund (extra)', type: 'money', value: p.monthlyOverfundCents, hint: 'Paid-up additions' })}
            ${field({ path: `policies.${i}.baseCreditPct`, label: 'Premium that becomes cash value', type: 'pct', value: p.baseCreditPct, hint: 'A practice guess you can change' })}
            ${field({ path: `policies.${i}.overfundCreditPct`, label: 'Overfund that becomes cash value', type: 'pct', value: p.overfundCreditPct })}
            ${field({ path: `policies.${i}.cashValueCents`, label: 'Cash value today', type: 'money', value: p.cashValueCents })}
            ${field({ path: `policies.${i}.loanBalanceCents`, label: 'Policy loan today', type: 'money', value: p.loanBalanceCents })}
            ${field({ path: `policies.${i}.loanAprPct`, label: 'Loan interest (yearly)', type: 'apr', value: p.loanAprPct, step: 0.01 })}
            ${field({ path: `policies.${i}.maxLoanPct`, label: 'Most you can borrow', type: 'pct', value: p.maxLoanPct, hint: 'Share of cash value' })}
            ${field({ path: `policies.${i}.premiumDay`, label: 'Premium day of month', type: 'day', value: p.premiumDay })}
          </div>
          <div class="mc-item-foot">
            <span class="mc-derived">Available to borrow now: <b class="mc-fig" data-d="avail-${i}"></b> ${badge(isPractice())}</span>
            <button type="button" class="mc-btn mc-btn-quiet" data-act="rm-policy" data-i="${i}">Remove policy</button>
          </div>
        </fieldset>`).join('')}
      </div>
      ${state.policies.length ? '' : '<p class="mc-empty">No policy yet. Add the whole life policy you are funding.</p>'}
      <button type="button" class="mc-btn" data-act="add-policy">Add a policy</button>`;
  }

  function renderStep3() {
    const bp = state.borrowPlan;
    if (!bp) {
      body(3).innerHTML = '<p class="mc-empty">Add the policy you are funding in step 2, then plan how much to borrow from it each month.</p><div class="mc-summary" data-slot="s3-summary"></div>';
      return;
    }
    body(3).innerHTML = `
      <div class="mc-fields">
        ${field({ path: 'borrowPlan.policyId', label: 'Borrow from', type: 'select', value: bp.policyId, choices: policyChoices() })}
        ${field({ path: 'borrowPlan.amountCents', label: 'Borrow this much each month', type: 'money', value: bp.amountCents })}
        ${field({ path: 'borrowPlan.day', label: 'On this day of the month', type: 'day', value: bp.day })}
      </div>
      <div class="mc-summary" data-slot="s3-summary"></div>`;
  }

  function landsInChoices() {
    return [['account', 'The family account'], ['extra', 'Straight to "Extra moves up"'],
      ...state.houses.map((h) => [`house:${h.num}`, `House ${h.num} · ${h.name || ''}`])];
  }

  function renderStep4() {
    const a = state.account;
    body(4).innerHTML = `
      <div class="mc-fields">
        ${field({ path: 'account.name', label: 'Account name', value: a.name, placeholder: 'Family account' })}
        ${field({ path: 'account.balanceCents', label: 'In the account today', type: 'money', value: a.balanceCents })}
      </div>
      <h3 class="mc-sub">Money coming in</h3>
      <div class="mc-list">
        ${state.income.map((x, i) => `
        <fieldset class="mc-item">
          <legend>${esc(x.name || `Income ${i + 1}`)}</legend>
          <div class="mc-fields">
            ${field({ path: `income.${i}.name`, label: 'Name', value: x.name, placeholder: 'Paycheck' })}
            ${field({ path: `income.${i}.source`, label: 'Where it comes from', value: x.source, placeholder: 'Employer, client, rent…' })}
            ${field({ path: `income.${i}.amountCents`, label: 'Amount', type: 'money', value: x.amountCents })}
            ${field({ path: `income.${i}.frequency`, label: 'How often', type: 'select', value: x.frequency, choices: INCOME_FREQ })}
            ${field({ path: `income.${i}.day`, label: 'Day it lands', type: 'day', value: x.day })}
            ${field({ path: `income.${i}.landsIn`, label: 'Where it goes', type: 'select', value: x.landsIn, choices: landsInChoices() })}
          </div>
          <div class="mc-item-foot"><span></span><button type="button" class="mc-btn mc-btn-quiet" data-act="rm-income" data-i="${i}">Remove</button></div>
        </fieldset>`).join('')}
      </div>
      ${state.income.length ? '' : '<p class="mc-empty">No income listed yet.</p>'}
      <button type="button" class="mc-btn" data-act="add-income">Add income</button>`;
  }

  function renderStep5() {
    body(5).innerHTML = `
      <div class="mc-summary" data-slot="s5-summary"></div>
      <div class="mc-houses" role="list" data-slot="house-tiles">
        ${state.houses.map((h, i) => `
        <div role="listitem"><button type="button" class="mc-house" data-act="open-house" data-i="${i}" aria-expanded="${openHouse === i}" aria-controls="mc-house-editor">
          <span class="mc-house-n">House ${esc(h.num)}</span>
          <span class="mc-house-t" data-d="htitle-${i}"></span>
          <span class="mc-house-e" data-d="htotal-${i}"></span>
          <span class="mc-house-c" data-d="hcard-${i}"></span>
        </button></div>`).join('')}
      </div>
      <div id="mc-house-editor" class="mc-house-editor" data-slot="house-editor"></div>`;
    renderHouseEditor();
  }

  function renderHouseEditor() {
    const el = slot('house-editor');
    if (!el) return;
    rootEl.querySelectorAll('.mc-house').forEach((b) => {
      const i = Number(b.dataset.i);
      b.setAttribute('aria-expanded', String(openHouse === i));
      b.classList.toggle('mc-open', openHouse === i);
    });
    if (openHouse == null || !state.houses[openHouse]) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    const i = openHouse;
    const h = state.houses[i];
    const c = h.card;
    el.innerHTML = `
      <div class="mc-head"><h3 class="mc-sub" tabindex="-1" data-slot="house-h">House ${esc(h.num)} · ${esc(h.name || '')}</h3>
        <button type="button" class="mc-btn mc-btn-quiet" data-act="close-house">Close</button></div>
      <div class="mc-fields">${field({ path: `houses.${i}.name`, label: 'House name', value: h.name })}</div>
      <h4 class="mc-sub2">Bills this House pays</h4>
      <div class="mc-list">
        ${h.expenses.map((x, j) => `
        <fieldset class="mc-item">
          <legend>${esc(x.name || `Bill ${j + 1}`)}</legend>
          <div class="mc-fields">
            ${field({ path: `houses.${i}.expenses.${j}.name`, label: 'Bill', value: x.name, placeholder: 'Rent, phone, groceries…' })}
            ${field({ path: `houses.${i}.expenses.${j}.amountCents`, label: 'Amount', type: 'money', value: x.amountCents })}
            ${field({ path: `houses.${i}.expenses.${j}.frequency`, label: 'How often', type: 'select', value: x.frequency, choices: EXPENSE_FREQ })}
            ${field({ path: `houses.${i}.expenses.${j}.dueDay`, label: 'Due day', type: 'day', value: x.dueDay })}
            ${(x.frequency === 'once' || x.frequency === 'yearly' || x.frequency === 'weekly') ? field({ path: `houses.${i}.expenses.${j}.startDate`, label: x.frequency === 'once' ? 'Date' : 'First date', type: 'date', value: x.startDate, optional: true }) : ''}
          </div>
          <div class="mc-item-foot"><span></span><button type="button" class="mc-btn mc-btn-quiet" data-act="rm-expense" data-i="${i}" data-j="${j}">Remove bill</button></div>
        </fieldset>`).join('')}
      </div>
      ${h.expenses.length ? '' : '<p class="mc-empty">No bills in this House yet.</p>'}
      <button type="button" class="mc-btn" data-act="add-expense" data-i="${i}">Add a bill</button>
      <h4 class="mc-sub2">This House's card</h4>
      <label class="mc-check"><input type="checkbox" data-act="toggle-card" data-i="${i}"${c ? ' checked' : ''}> This House pays its bills with its own card</label>
      ${c ? `<div class="mc-fields">
        ${field({ path: `houses.${i}.card.name`, label: 'Card name', value: c.name })}
        ${field({ path: `houses.${i}.card.limitCents`, label: 'Credit limit', type: 'money', value: c.limitCents })}
        ${field({ path: `houses.${i}.card.balanceCents`, label: 'Balance today', type: 'money', value: c.balanceCents })}
        ${field({ path: `houses.${i}.card.aprPct`, label: 'Interest (yearly)', type: 'apr', value: c.aprPct, step: 0.01 })}
        ${field({ path: `houses.${i}.card.dueDay`, label: 'Payment due day', type: 'day', value: c.dueDay })}
      </div>` : '<p class="mc-empty">Without a card, this House\'s bills come straight out of the family account.</p>'}`;
  }

  function renderStep6() {
    const t = state.trading;
    const manualDates = Object.keys(t.manual || {}).sort();
    body(6).innerHTML = `
      <div class="mc-bigbox">
        <span class="mc-lbl">Daily trading target</span>
        <span class="mc-big mc-fig" data-d="daily-target"></span>
        <span class="mc-hint">What profits must make each day so the cards get paid and the policy loan does not grow. ${badge(isPractice())}</span>
      </div>
      <fieldset class="mc-radios">
        <legend>How profits are counted</legend>
        <label class="mc-check"><input type="radio" name="mc-trading-mode" data-path="trading.mode" data-type="text" value="target"${t.mode !== 'manual' ? ' checked' : ''}> Aim for a share of the target</label>
        <label class="mc-check"><input type="radio" name="mc-trading-mode" data-path="trading.mode" data-type="text" value="manual"${t.mode === 'manual' ? ' checked' : ''}> Enter each day's profit myself</label>
      </fieldset>
      ${t.mode !== 'manual' ? `
      <div class="mc-f mc-slider">
        <label for="mcf-trading-targetPct">Trading makes <output data-d="target-pct-out" for="mcf-trading-targetPct"></output> of its target</label>
        <input id="mcf-trading-targetPct" type="range" min="0" max="200" step="5" data-path="trading.targetPct" data-type="slider" value="${esc(Math.round(num(t.targetPct, 1) * 100))}" aria-describedby="mcf-trading-targetPct-err">
        <span class="mc-err" id="mcf-trading-targetPct-err" data-err-for="trading.targetPct" role="alert"></span>
        <span class="mc-hint">Profit per day at this pace: <b class="mc-fig" data-d="target-day"></b></span>
      </div>` : `
      <div class="mc-manual">
        <div class="mc-fields">
          <div class="mc-f"><label for="mc-manual-date">Day</label><input id="mc-manual-date" type="date" value="${esc(state.startDate || todayISO())}"></div>
          <div class="mc-f"><label for="mc-manual-amt">Profit that day</label><span class="mc-money-in"><span aria-hidden="true">$</span><input id="mc-manual-amt" type="text" inputmode="decimal" autocomplete="off" placeholder="0"></span>
            <span class="mc-err" data-slot="manual-err" role="alert"></span></div>
        </div>
        <button type="button" class="mc-btn" data-act="add-manual">Add this day</button>
        ${manualDates.length ? `<ul class="mc-manual-list">${manualDates.map((d) => `
          <li>${field({ path: `trading.manual.${d}`, label: fmtDate(d), type: 'money', value: t.manual[d] })}
          <button type="button" class="mc-btn mc-btn-quiet" data-act="rm-manual" data-d="${esc(d)}" aria-label="Remove ${esc(fmtDate(d))}">Remove</button></li>`).join('')}</ul>`
          : '<p class="mc-empty">No days entered yet. Days you leave out count as no profit.</p>'}
      </div>`}
      <p class="mc-hint">Practice only: you set the targets and the bots; nothing here places a trade.</p>`;
  }

  function renderStep7() {
    body(7).innerHTML = `
      <div class="mc-fields">
        ${showPolicies || state.policies.length ? field({ path: 'loanPaydownPct', label: 'First, share that pays down the policy loan', type: 'pct', value: state.loanPaydownPct }) : ''}
      </div>
      <h3 class="mc-sub">Then the rest moves up to</h3>
      <div class="mc-list">
        ${state.extra.map((x, i) => `
        <fieldset class="mc-item mc-item-row">
          <legend class="mc-vh">${esc(x.name || `Place ${i + 1}`)}</legend>
          <div class="mc-fields">
            ${field({ path: `extra.${i}.name`, label: 'Place', value: x.name, placeholder: 'Investments' })}
            ${field({ path: `extra.${i}.pct`, label: 'Share', type: 'pct', value: x.pct })}
          </div>
          <button type="button" class="mc-btn mc-btn-quiet" data-act="rm-extra" data-i="${i}">Remove</button>
        </fieldset>`).join('')}
      </div>
      <p class="mc-derived" data-d="extra-left"></p>
      <button type="button" class="mc-btn" data-act="add-extra">Add a place</button>`;
  }

  const STEP_RENDERERS = [renderStep1, renderStep2, renderStep3, renderStep4, renderStep5, renderStep6, renderStep7];
  function renderEditors(which) {
    (which || [1, 2, 3, 4, 5, 6, 7]).forEach((n) => STEP_RENDERERS[n - 1]());
    paintErrors();
  }

  // ---------- derived figures ----------
  function fig(label, cents, tone = '', note = '') {
    return `<div class="mc-figbox${tone ? ' mc-' + tone : ''}"><span class="mc-lbl">${esc(label)}</span><span class="mc-fig">${esc(money(cents, { whole: Math.abs(num(cents)) >= 100000 }))}</span>${note ? `<span class="mc-hint">${esc(note)}</span>` : ''}</div>`;
  }
  const setD = (key, text) => { const el = rootEl.querySelector(`[data-d="${key}"]`); if (el) el.textContent = text; };
  const setHTML = (name, html) => { const el = slot(name); if (el) el.innerHTML = html; };

  function renderDerived() {
    if (destroyed) return;
    const practice = isPractice();
    ['strip-badge', 'meter-badge', 'tl-badge', 'sc-badge'].forEach((n) => setHTML(n, badge(practice)));

    const w = tryCall(() => engine.whereYouAre(state), null);
    const m = tryCall(() => engine.monthlyNumbers(state), null);

    // Sticky strip
    if (w) {
      const gap = num(w.monthlyGapCents);
      setHTML('strip-figs',
        fig('In the account', w.cashCents, num(w.cashCents) < 0 ? 'burn' : '') +
        (showPolicies || state.policies.length ? fig('Policy cash value', w.cashValueCents) + fig('Policy loan', w.loanCents) : '') +
        fig('Card balances', w.cardBalancesCents) +
        fig('Monthly gap', Math.abs(gap), gap > 0 ? 'burn' : 'in', gap > 0 ? 'short each month' : 'to spare each month'));
      const goals = w.goals || state.goals || {};
      const gg = w.goalGaps || {};
      const parts = [];
      if (num(goals.monthlyPassiveIncomeCents) > 0) {
        const g = num(gg.monthlyPassiveIncomeCents);
        parts.push(`<span class="mc-goal">Passive income ${esc(money(goals.monthlyPassiveIncomeCents, { whole: true }))}/mo · <b class="${g > 0 ? 'mc-burn' : 'mc-in'}">${g > 0 ? esc(money(g, { whole: true })) + ' to go' : 'reached'}</b></span>`);
      }
      if (num(goals.investmentsCents) > 0) {
        const g = num(gg.investmentsCents);
        parts.push(`<span class="mc-goal">Investments ${esc(money(goals.investmentsCents, { whole: true }))} · <b class="${g > 0 ? 'mc-burn' : 'mc-in'}">${g > 0 ? esc(money(g, { whole: true })) + ' to go' : 'reached'}</b></span>`);
      }
      if (goals.debtFreeBy) parts.push(`<span class="mc-goal">Debt free by ${esc(fmtDate(goals.debtFreeBy, { month: 'short', day: 'numeric', year: 'numeric' }))}</span>`);
      setHTML('strip-goals', `<span class="mc-lbl">Where you're going</span> ${parts.length ? parts.join('') : '<a href="#mc-step-1" class="mc-goal">Set a goal in step 1</a>'}`);

      setHTML('s1-summary', `<div class="mc-figs">
        ${fig('Net worth (practice)', w.netWorthCents, num(w.netWorthCents) < 0 ? 'burn' : '')}
        ${showPolicies || state.policies.length ? fig('Can borrow now', w.availableToBorrowCents) : ''}
        ${fig('Card room left', num(w.cardLimitsCents) - num(w.cardBalancesCents))}
        ${fig('Bills per month', w.monthlyExpensesCents, 'burn')}
        ${fig('Income per month', w.monthlyIncomeCents, 'in')}
      </div>${badge(practice)}`);
    } else {
      setHTML('strip-figs', '<p class="mc-hint">These numbers will show once the cycle engine loads.</p>');
    }

    // Step 2 per-policy availability
    state.policies.forEach((p, i) => setD(`avail-${i}`, money(tryCall(() => engine.availableToBorrow(p), 0))));

    // Step 3 summary
    const bp = state.borrowPlan || {};
    const pol = state.policies.find((p) => p.id === bp.policyId);
    const avail = pol ? tryCall(() => engine.availableToBorrow(pol), 0) : 0;
    setHTML('s3-summary', pol
      ? `<div class="mc-figs">${fig('Available to borrow now', avail)}${fig('Loan interest per month', m ? m.loanInterestCents : 0, 'burn')}</div>
         ${num(bp.amountCents) > avail ? `<p class="mc-warn">You planned ${esc(money(bp.amountCents))}, but only ${esc(money(avail))} is available today, so the cycle borrows what is there.</p>` : ''}${badge(practice)}`
      : '');

    // Step 5 tiles + total
    state.houses.forEach((h, i) => {
      setD(`htitle-${i}`, h.name || '');
      const t = m && m.byHouse ? num(m.byHouse[h.num] ?? m.byHouse[String(h.num)]) : 0;
      setD(`htotal-${i}`, t ? money(t, { whole: true }) + '/mo' : 'No bills yet');
      setD(`hcard-${i}`, h.card ? 'Card · ' + (h.card.name || 'card') : 'No card');
    });
    const hh = rootEl.querySelector('[data-slot="house-h"]');
    if (hh && openHouse != null && state.houses[openHouse]) hh.textContent = `House ${state.houses[openHouse].num} · ${state.houses[openHouse].name || ''}`;
    setHTML('s5-summary', m ? `<div class="mc-figs">${fig('All bills per month', m.expensesCents, 'burn')}${fig('Card interest if carried', m.cardInterestIfCarriedCents, 'burn', 'per month')}</div>${badge(practice)}` : '');

    // Step 6
    const daily = m ? num(m.dailyTradingTargetCents) : 0;
    setD('daily-target', money(daily));
    setD('target-pct-out', pct(state.trading.targetPct));
    setD('target-day', money(Math.round(daily * num(state.trading.targetPct, 1))));

    // Step 7 remainder
    const sumPct = state.extra.reduce((a, x) => a + num(x.pct), 0);
    setD('extra-left', sumPct > 1.0001
      ? `These shares add up to ${pct(sumPct)}; bring them to 100% or less.`
      : `${pct(Math.max(0, 1 - sumPct))} of the extra stays in the family account.`);

    renderMeter();
    renderTimeline();
    renderScenarios();
  }

  function renderMeter() {
    const h = tryCall(() => engine.hourly(state, new Date()), null);
    if (!h) { setHTML('meter', '<p class="mc-hint">The hourly meter will show once the cycle engine loads.</p>'); return; }
    const inH = num(h.inPerHourCents), burnH = num(h.burnPerHourCents), net = num(h.netPerHourCents, inH - burnH);
    const max = Math.max(inH, burnH, 1);
    const ts = h.todaySoFar || {};
    const tsNet = num(ts.inCents) - num(ts.burnCents);
    setHTML('meter', `
      <div class="mc-meter-rows">
        <div class="mc-meter-row"><span class="mc-lbl">Money in</span><span class="mc-bar"><span class="mc-bar-in" style="width:${(inH / max * 100).toFixed(1)}%"></span></span><span class="mc-fig mc-in">${esc(money(inH))}/hr</span></div>
        <div class="mc-meter-row"><span class="mc-lbl">Burning</span><span class="mc-bar"><span class="mc-bar-burn" style="width:${(burnH / max * 100).toFixed(1)}%"></span></span><span class="mc-fig mc-burn">${esc(money(burnH))}/hr</span></div>
      </div>
      <div class="mc-figs">
        <div class="mc-figbox ${net >= 0 ? 'mc-in' : 'mc-burn'}"><span class="mc-lbl">Net each hour</span><span class="mc-fig">${net >= 0 ? '+' : ''}${esc(money(net))}</span></div>
        <div class="mc-figbox"><span class="mc-lbl">Today so far</span><span class="mc-fig"><span class="mc-in">+${esc(money(ts.inCents))}</span> <span class="mc-burn">−${esc(money(Math.abs(num(ts.burnCents))))}</span></span><span class="mc-hint">${tsNet >= 0 ? 'ahead' : 'behind'} by ${esc(money(Math.abs(tsNet)))} · updates every minute</span></div>
      </div>`);
  }

  function renderTimeline() {
    const sim = tryCall(() => engine.simulate(state, { days: 30 }), null);
    if (!sim || !Array.isArray(sim.days)) { setHTML('timeline', '<p class="mc-hint">The 30-day run will show once the cycle engine loads.</p>'); return; }
    const dayHTML = (d) => `
      <div class="mc-day">
        <div class="mc-day-h"><span>${esc(fmtDate(d.date))}</span><span class="mc-hint">end of day: account <b class="${num(d.account) < 0 ? 'mc-burn' : ''}">${esc(money(d.account))}</b> · loan ${esc(money(d.loan))}</span></div>
        <ul class="mc-events">${(d.events || []).map((ev) => `
          <li class="mc-ev">${tagFor(ev.step)}<span class="mc-ev-l">${esc(ev.label || ev.kind || '')}</span><span class="mc-fig${eventTone(ev) ? ' mc-' + (eventTone(ev) === 'in' ? 'in' : 'burn') : ''}">${esc(money(ev.amountCents))}</span></li>`).join('')}
        </ul>
      </div>`;
    const withEvents = sim.days.map((d, i) => ({ d, i })).filter(({ d }) => (d.events || []).length);
    const first = withEvents.filter(({ i }) => i < 7).map(({ d }) => dayHTML(d)).join('');
    const rest = withEvents.filter(({ i }) => i >= 7).map(({ d }) => dayHTML(d)).join('');
    const t = sim.totals || {};
    const sf = Array.isArray(sim.shortfalls) ? sim.shortfalls : [];
    const wasOpen = !!rootEl.querySelector('[data-slot="timeline"] details[open]');
    setHTML('timeline', `
      <div class="mc-figs">
        ${fig('Profits', t.profitsCents, 'in')}
        ${fig('Paid to cards', t.cardPaymentsCents)}
        ${fig('Interest', num(t.cardInterestCents) + num(t.loanInterestCents), 'burn', 'cards + loan')}
        ${fig('Moved up', sumVals(t.movedUpCents), 'in')}
      </div>
      ${sf.length ? `<div class="mc-warn"><b>Short ${sf.length} time${sf.length > 1 ? 's' : ''}:</b> ${sf.slice(0, 6).map((s) => `${esc(fmtDate(s.date, { month: 'short', day: 'numeric' }))} ${s.kind === 'card' ? 'a card' : 'the account'} was ${esc(money(s.amountCents))} short`).join('; ')}${sf.length > 6 ? '…' : ''}</div>` : ''}
      ${first || '<p class="mc-empty">Nothing happens in the first 7 days with these numbers.</p>'}
      ${rest ? `<details class="mc-more"${wasOpen ? ' open' : ''}><summary>Show days 8 to 30</summary>${rest}</details>` : ''}`);
  }

  function renderScenarios() {
    const rows = tryCall(() => engine.scenarios(state, [1, 0.5, 0], 30), null);
    if (!Array.isArray(rows)) { setHTML('scenarios', '<p class="mc-hint">These will show once the cycle engine loads.</p>'); return; }
    const loanNow = state.policies.reduce((a, p) => a + num(p.loanBalanceCents), 0);
    const withLoan = showPolicies || state.policies.length > 0;
    const acct0 = num(state.account && state.account.balanceCents);
    const label = (p) => (p >= 1 ? 'Full target' : p <= 0 ? 'No profit' : pct(p) + ' of target');
    const phrase = (p) => (p >= 1 ? 'hits its full target' : p <= 0 ? 'makes nothing' : p === 0.5 ? 'makes half its target' : `makes ${pct(p)} of its target`);
    setHTML('scenarios', `
      <div class="mc-tablewrap"><table class="mc-table">
        <thead><tr><th scope="col">Trading</th><th scope="col" class="mc-n">Cards end</th><th scope="col" class="mc-n">Card interest</th>${withLoan ? '<th scope="col" class="mc-n">Loan end</th>' : ''}<th scope="col" class="mc-n">Account end</th><th scope="col" class="mc-n">Moved up</th></tr></thead>
        <tbody>${rows.map((r) => `<tr>
          <th scope="row">${esc(label(num(r.profitPct)))}</th>
          <td class="mc-n${num(r.cardBalanceEndCents) > 0 ? ' mc-burn' : ''}">${esc(money(r.cardBalanceEndCents))}</td>
          <td class="mc-n${num(r.cardInterestCents) > 0 ? ' mc-burn' : ''}">${esc(money(r.cardInterestCents))}</td>
          ${withLoan ? `<td class="mc-n">${esc(money(r.loanEndCents))}</td>` : ''}<td class="mc-n${num(r.accountEndCents) < acct0 ? ' mc-burn' : ''}">${esc(money(r.accountEndCents))}</td>
          <td class="mc-n mc-in">${esc(money(sumVals(r.movedUpCents)))}</td></tr>`).join('')}</tbody>
      </table></div>
      <ul class="mc-sentences">${rows.map((r) => {
        const loanEnd = num(r.loanEndCents);
        const loanPart = loanEnd > loanNow ? `the policy loan grows to ${money(loanEnd)}` : `the policy loan ends at ${money(loanEnd)}`;
        const acctEnd = num(r.accountEndCents);
        const acctPart = acctEnd < acct0 ? `${money(acct0 - acctEnd)} comes out of your account to cover what profits didn't` : `your account ends at ${money(acctEnd)}`;
        return `<li>If trading ${esc(phrase(num(r.profitPct)))}, ${esc(acctPart)}, your cards end the month at ${esc(money(r.cardBalanceEndCents))} and cost ${esc(money(r.cardInterestCents))} in interest${withLoan ? ', and ' + esc(loanPart) : ''}.</li>`;
      }).join('')}</ul>`);
  }

  // ---------- validation + errors ----------
  function runValidate() {
    const v = tryCall(() => engine.validate(state), { ok: true, errors: [] }) || { ok: true, errors: [] };
    engineErrors = Array.isArray(v.errors) ? v.errors.map((e) => ({ path: normPath(e.path || ''), message: String(e.message || 'Check this value') })) : [];
    return v.ok !== false && engineErrors.length === 0;
  }

  function humanPath(p) {
    const k = splitPath(p);
    if (k[0] === 'houses' && state.houses[k[1]]) return `House ${state.houses[k[1]].num}` + (k[2] === 'card' ? ' card' : k[2] === 'expenses' ? ` bill ${num(k[3]) + 1}` : '');
    if (k[0] === 'policies') return `Policy ${num(k[1]) + 1}`;
    if (k[0] === 'income') return `Income ${num(k[1]) + 1}`;
    if (k[0] === 'extra') return `Extra place ${num(k[1]) + 1}`;
    if (k[0] === 'borrowPlan') return 'Borrow plan';
    if (k[0] === 'goals') return 'Goals';
    if (k[0] === 'trading') return 'Trading';
    return k[0] || 'Plan';
  }

  function paintErrors() {
    const all = new Map();
    engineErrors.forEach((e) => { if (!all.has(e.path)) all.set(e.path, e.message); });
    Object.entries(localErrors).forEach(([p, msg]) => all.set(p, msg));
    const shown = new Set();
    rootEl.querySelectorAll('[data-err-for]').forEach((el) => {
      const p = el.dataset.errFor;
      const msg = all.get(p) || '';
      el.textContent = msg;
      if (msg) shown.add(p);
      const input = rootEl.querySelector(`[data-path="${CSS_ESCAPE(p)}"]`);
      if (input) input.setAttribute('aria-invalid', msg ? 'true' : 'false');
    });
    const box = slot('errors');
    const unshown = [...all.entries()].filter(([p]) => !shown.has(p));
    if (unshown.length) {
      box.hidden = false;
      box.innerHTML = `<b>Fix ${unshown.length === 1 ? 'this' : 'these'} to save:</b><ul>${unshown.map(([p, msg]) => `<li>${esc(humanPath(p))}: ${esc(msg)}</li>`).join('')}</ul>`;
    } else {
      box.hidden = true;
      box.innerHTML = '';
    }
  }
  const CSS_ESCAPE = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));

  // ---------- save ----------
  function setSave(kind, text) {
    const el = slot('save');
    if (!el) return;
    el.className = 'mc-save mc-save-' + kind;
    el.innerHTML = esc(text) + (kind === 'error' ? ' <button type="button" class="mc-btn mc-btn-quiet mc-btn-sm" data-act="retry-save">Try again</button>' : '');
  }

  function scheduleSave() {
    savePending = true;
    clearTimeout(saveTimer);
    const ok = runValidate() && Object.keys(localErrors).length === 0;
    paintErrors();
    if (!ok) { setSave('blocked', 'Not saved · fix the marked fields'); return; }
    setSave('pending', 'Saving…');
    saveTimer = setTimeout(saveNow, SAVE_DEBOUNCE_MS);
  }

  async function saveNow() {
    clearTimeout(saveTimer);
    if (destroyed && !savePending) return;
    if (saving) { saveAgain = true; return; }
    const ok = runValidate() && Object.keys(localErrors).length === 0;
    if (!destroyed) paintErrors();
    if (!ok) { setSave('blocked', 'Not saved · fix the marked fields'); return; }
    saving = true; savePending = false;
    setSave('pending', 'Saving…');
    try {
      await store.save(clone(state));
      if (!saveAgain) setSave('ok', 'Saved');
    } catch (e) {
      savePending = true;
      setSave('error', 'Not saved');
    } finally {
      saving = false;
      if (saveAgain) { saveAgain = false; saveNow(); }
    }
  }

  function scheduleDerived() {
    clearTimeout(derivedTimer);
    derivedTimer = setTimeout(renderDerived, DERIVED_DEBOUNCE_MS);
  }

  function changed({ editors, derivedNow } = {}) {
    if (editors) renderEditors(editors);
    if (derivedNow) renderDerived(); else scheduleDerived();
    scheduleSave();
  }

  // ---------- events ----------
  function onInput(e) {
    const el = e.target;
    if (!el || !el.dataset || !el.dataset.path) return;
    if (el.type === 'radio' && !el.checked) return;
    const path = el.dataset.path;
    const r = parseField(el);
    if (r.error) {
      localErrors[path] = r.error;
      paintErrors();
      setSave('blocked', 'Not saved · fix the marked fields');
      return;
    }
    delete localErrors[path];
    const k = splitPath(path);
    const same = getAt(state, path) === r.value;
    if (!same) setAt(state, path, r.value);

    // Labels that mirror a name update as you type.
    if (k[0] === 'policies' && k[2] === 'name') updateLegend(el, r.value || `Policy ${num(k[1]) + 1}`);
    if (k[0] === 'income' && k[2] === 'name') updateLegend(el, r.value || `Income ${num(k[1]) + 1}`);
    if (k[0] === 'houses' && k[2] === 'expenses' && k[4] === 'name') updateLegend(el, r.value || `Bill ${num(k[3]) + 1}`);

    // Other editors that show a name (the borrow-from list, the "where it goes" list) redraw on 'change'
    // only, so typing never loses focus.
    if (e.type === 'change') {
      if (k[0] === 'policies' && k[2] === 'name') renderEditors([3]);
      if (k[0] === 'houses' && k[2] === 'name') renderEditors([4]);
    }
    if (same) { paintErrors(); return; }

    if (path === 'trading.mode') {
      renderEditors([6]);
      focusSel(`input[name="mc-trading-mode"][value="${r.value === 'manual' ? 'manual' : 'target'}"]`);
    } else if (k[0] === 'houses' && k[2] === 'expenses' && k[4] === 'frequency') {
      renderHouseEditor();
      paintErrors();
      focusPath(path);
    }
    changed();
  }

  function updateLegend(el, text) {
    const fs = el.closest('fieldset');
    const lg = fs && fs.querySelector(':scope > legend');
    if (lg) lg.textContent = text;
  }

  function focusPath(path, select = false) {
    const el = rootEl.querySelector(`[data-path="${CSS_ESCAPE(normPath(path))}"]`);
    if (el) { el.focus(); if (select && el.type === 'text' && el.select) el.select(); }
  }
  function focusSel(sel) { const el = rootEl.querySelector(sel); if (el) el.focus(); }

  function onClick(e) {
    const btn = e.target.closest && e.target.closest('[data-act]');
    if (!btn || !rootEl.contains(btn)) return;
    const act = btn.dataset.act;
    const i = Number(btn.dataset.i);
    switch (act) {
      case 'add-policy': {
        const p = { id: newId('pol'), name: `Policy ${state.policies.length + 1}`, carrier: '', monthlyPremiumCents: 0, monthlyOverfundCents: 0,
          baseCreditPct: 0.6, overfundCreditPct: 0.9, cashValueCents: 0, loanBalanceCents: 0, loanAprPct: 5, maxLoanPct: 0.9, premiumDay: 1 };
        state.policies.push(p);
        if (!state.borrowPlan) state.borrowPlan = { policyId: p.id, amountCents: 0, day: 1 };
        else if (!state.policies.some((x) => x.id === state.borrowPlan.policyId)) state.borrowPlan.policyId = p.id;
        changed({ editors: [2, 3], derivedNow: true });
        focusPath(`policies.${state.policies.length - 1}.name`, true);
        break;
      }
      case 'rm-policy': {
        const [gone] = state.policies.splice(i, 1);
        if (!state.policies.length) { state.borrowPlan = null; clearLocal('borrowPlan.'); }
        else if (gone && state.borrowPlan && state.borrowPlan.policyId === gone.id) state.borrowPlan.policyId = state.policies[0].id;
        clearLocal('policies.');
        changed({ editors: [2, 3], derivedNow: true });
        focusSel('[data-act="add-policy"]');
        break;
      }
      case 'add-income':
        state.income.push({ id: newId('inc'), name: `Income ${state.income.length + 1}`, source: '', amountCents: 0, frequency: 'monthly', day: 1, landsIn: 'account' });
        changed({ editors: [4], derivedNow: true });
        focusPath(`income.${state.income.length - 1}.name`, true);
        break;
      case 'rm-income':
        state.income.splice(i, 1);
        clearLocal('income.');
        changed({ editors: [4], derivedNow: true });
        focusSel('[data-act="add-income"]');
        break;
      case 'open-house':
        openHouse = openHouse === i ? null : i;
        renderHouseEditor();
        renderDerived();
        paintErrors();
        if (openHouse != null) { const h = slot('house-h'); if (h) { h.focus(); if (h.scrollIntoView) h.scrollIntoView({ block: 'nearest' }); } }
        break;
      case 'close-house': {
        const was = openHouse;
        openHouse = null;
        renderHouseEditor();
        focusSel(`.mc-house[data-i="${was}"]`);
        break;
      }
      case 'add-expense': {
        const h = state.houses[i];
        h.expenses.push({ id: newId('exp'), name: `Bill ${h.expenses.length + 1}`, amountCents: 0, dueDay: 1, frequency: 'monthly' });
        renderHouseEditor();
        changed({ derivedNow: true });
        focusPath(`houses.${i}.expenses.${h.expenses.length - 1}.name`, true);
        break;
      }
      case 'rm-expense': {
        state.houses[i].expenses.splice(Number(btn.dataset.j), 1);
        clearLocal(`houses.${i}.expenses.`);
        renderHouseEditor();
        changed({ derivedNow: true });
        focusSel(`[data-act="add-expense"][data-i="${i}"]`);
        break;
      }
      case 'add-extra':
        state.extra.push({ id: newId('ext'), name: `Place ${state.extra.length + 1}`, pct: 0 });
        changed({ editors: [7], derivedNow: true });
        focusPath(`extra.${state.extra.length - 1}.name`, true);
        break;
      case 'rm-extra':
        state.extra.splice(i, 1);
        clearLocal('extra.');
        changed({ editors: [7], derivedNow: true });
        focusSel('[data-act="add-extra"]');
        break;
      case 'add-manual': {
        const d = rootEl.querySelector('#mc-manual-date');
        const a = rootEl.querySelector('#mc-manual-amt');
        const errEl = slot('manual-err');
        const n = Number(String(a.value).replace(/[$,\s]/g, ''));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d.value)) { errEl.textContent = 'Pick a day'; d.focus(); break; }
        if (String(a.value).trim() === '' || !Number.isFinite(n)) { errEl.textContent = 'Enter the profit, like 125.50'; a.focus(); break; }
        state.trading.manual[d.value] = Math.round(n * 100);
        changed({ editors: [6], derivedNow: true });
        focusSel('#mc-manual-amt');
        break;
      }
      case 'rm-manual':
        delete state.trading.manual[btn.dataset.d];
        delete localErrors[`trading.manual.${btn.dataset.d}`];
        changed({ editors: [6], derivedNow: true });
        focusSel('[data-act="add-manual"]');
        break;
      case 'retry-save':
        saveNow();
        break;
      default:
        break;
    }
  }

  function onChangeToggle(e) {
    const el = e.target;
    if (!el || el.dataset.act !== 'toggle-card') return;
    const i = Number(el.dataset.i);
    const h = state.houses[i];
    if (!h) return;
    if (el.checked) h.card = h.card || { name: `${h.name || 'House ' + h.num} card`, limitCents: 0, balanceCents: 0, aprPct: 24, dueDay: 15 };
    else { h.card = null; clearLocal(`houses.${i}.card.`); }
    renderHouseEditor();
    changed({ derivedNow: true });
    focusSel(`[data-act="toggle-card"][data-i="${i}"]`);
  }

  function clearLocal(prefix) { Object.keys(localErrors).forEach((k) => { if (k.startsWith(prefix)) delete localErrors[k]; }); }

  function onHide() { if (savePending && document.visibilityState === 'hidden') saveNow(); }
  function onPageHide() { if (savePending) saveNow(); }

  rootEl.addEventListener('input', onInput);
  rootEl.addEventListener('change', onInput);
  rootEl.addEventListener('change', onChangeToggle);
  rootEl.addEventListener('click', onClick);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onHide);
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide);

  // ---------- first paint ----------
  renderEditors();
  runValidate();
  paintErrors();
  renderDerived();
  setSave(loadedFromStore ? 'ok' : 'idle', loadedFromStore ? 'Saved' : 'Not saved yet · practice plan');
  tickTimer = setInterval(renderMeter, TICK_MS);

  return {
    getState: () => clone(state),
    setState(next) {
      state = ensureShape(clone(next), engine);
      openHouse = null;
      Object.keys(localErrors).forEach((k) => delete localErrors[k]);
      renderEditors();
      renderDerived();
      scheduleSave();
    },
    refresh: renderDerived,
    saveNow,
    destroy() {
      destroyed = true;
      clearTimeout(derivedTimer);
      clearInterval(tickTimer);
      if (savePending) saveNow(); else clearTimeout(saveTimer);
      rootEl.removeEventListener('input', onInput);
      rootEl.removeEventListener('change', onInput);
      rootEl.removeEventListener('change', onChangeToggle);
      rootEl.removeEventListener('click', onClick);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onHide);
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
    },
  };
}

export default mountCycle;
