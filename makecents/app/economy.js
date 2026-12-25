// makeCENTS · My Home Economy (Phase 1, practice money only)
// Sign-in (Supabase), one private Home Economy per family, bills per House,
// the daily deposit split, bot targets, Plaid sandbox balances, $22 Stripe test checkout, Kings chat.
import { requiredToday, monthlyCents, houseSummary, todayISO } from '/lib/engine.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (c) => {
  const v = (Number(c) || 0) / 100;
  return (v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
};
const toCents = (s) => Math.round(parseFloat(String(s).replace(/[$,\s]/g, '')) * 100);
const fmtDate = (iso) => (iso ? new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
const FREQ = { weekly: 'weekly', biweekly: 'every 2 weeks', monthly: 'monthly', yearly: 'yearly', once: 'one time' };
const VIEWS = ['vLoading', 'vSetup', 'vAuth', 'vFamily', 'vApp'];
const show = (v) => VIEWS.forEach((id) => $(id).classList.toggle('hide', id !== v));
const say = (el, text, kind = '') => { const m = $(el); m.textContent = text || ''; m.className = 'msg' + (kind ? ' ' + kind : ''); };

let sb = null, cfg = null, session = null;
const S = { family: null, houses: [], bills: [], targets: [], king: 'cash', chats: { cash: [], credit: [], crypto: [] } };
const params = new URLSearchParams(location.search);
const today = todayISO();

// ---------- API helper ----------
async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (session?.access_token) headers.authorization = 'Bearer ' + session.access_token;
  const res = await fetch('/api/' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const e = new Error(data.message || friendly(data.error) || 'Something went wrong (' + res.status + ')');
    e.code = data.error; e.status = res.status; throw e;
  }
  return data;
}
function friendly(code) {
  return ({
    not_configured: 'This part is waiting on its setup keys in Vercel.',
    live_key_refused: 'Checkout only runs in Stripe test mode during Phase 1.',
    plaid_env_refused: 'Plaid only runs in sandbox during Phase 1.',
    unauthorized: 'Please sign in again.',
    not_a_member: 'This Home Economy belongs to another family.',
    owner_only: 'Only the family owner can do that.',
    kings_not_configured: 'The Kings can talk once the Claude API key is added.',
    already_subscribed: 'Your membership is already active.',
  })[code];
}

// ---------- Boot ----------
async function boot() {
  try { cfg = await (await fetch('/api/config')).json(); } catch { cfg = null; }
  if (!cfg?.features?.supabase || !cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    const f = cfg?.features || {};
    const pending = [!f.supabase && 'family database', !f.stripe && 'checkout', !f.plaid && 'account linking'].filter(Boolean);
    $('setupMissing').textContent = pending.length ? 'Still connecting: ' + pending.join(', ') + '.' : '';
    show('vSetup');
    return;
  }
  const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
  sb = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  const { data } = await sb.auth.getSession();
  session = data.session;
  sb.auth.onAuthStateChange((_e, s) => {
    const was = !!session; session = s;
    if (!!s !== was) route();
  });
  route();
}

async function route() {
  $('signOut').classList.toggle('hide', !session);
  $('who').textContent = session?.user?.email || '';
  if (!session) { $('planBadge').classList.add('hide'); show('vAuth'); return; }
  const { data, error } = await sb.from('families').select('*').order('created_at').limit(1);
  if (error) { show('vAuth'); say('authMsg', error.message, 'err'); return; }
  if (!data.length) { show('vFamily'); return; }
  S.family = data[0];
  show('vApp');
  await afterReturnFromCheckout();
  await loadAll();
  if (params.get('buy') === '1' && S.family.plan !== 'founding') startCheckout();
}

// ---------- Auth ----------
$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  say('authMsg', 'Signing in…');
  const { error } = await sb.auth.signInWithPassword({ email: $('authEmail').value.trim(), password: $('authPass').value });
  say('authMsg', error ? error.message : '', error ? 'err' : '');
});
$('btnSignUp').addEventListener('click', async () => {
  const email = $('authEmail').value.trim(), password = $('authPass').value;
  if (!email || password.length < 8) return say('authMsg', 'Enter your email and a password of at least 8 characters.', 'err');
  say('authMsg', 'Creating your account…');
  const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + '/economy' } });
  if (error) return say('authMsg', error.message, 'err');
  say('authMsg', data.session ? '' : 'Check your email to confirm your account, then come back here.', 'ok');
});
$('btnMagic').addEventListener('click', async () => {
  const email = $('authEmail').value.trim();
  if (!email) return say('authMsg', 'Enter your email first.', 'err');
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + '/economy' + location.search } });
  say('authMsg', error ? error.message : 'Check your email for a sign-in link.', error ? 'err' : 'ok');
});
$('signOut').addEventListener('click', async () => { await sb.auth.signOut(); location.href = '/economy'; });

$('familyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  say('familyMsg', 'Building your 12 Houses…');
  const { error } = await sb.rpc('create_family', { p_name: $('familyName').value.trim() });
  if (error) return say('familyMsg', error.message, 'err');
  route();
});

// ---------- Load + render ----------
async function loadAll() {
  const fid = S.family.id;
  const [h, b, t, d, p] = await Promise.all([
    sb.from('houses').select('*').eq('family_id', fid).order('num'),
    sb.from('bills').select('*').eq('family_id', fid).eq('active', true).order('next_due'),
    sb.from('house_targets').select('*').eq('family_id', fid).eq('on_date', today),
    sb.from('deposits').select('amount_cents, deposited_on, source, created_at').eq('family_id', fid).order('created_at', { ascending: false }).limit(6),
    sb.from('bill_payments').select('bill_name, paid_cents, amount_due_cents, paid_on, status, created_at').eq('family_id', fid).order('created_at', { ascending: false }).limit(6),
  ]);
  const err = [h, b, t, d, p].find((r) => r.error);
  if (err) say('appMsg', err.error.message, 'err');
  S.houses = h.data || []; S.bills = b.data || []; S.targets = t.data || [];
  S.activity = [
    ...(d.data || []).map((x) => ({ at: x.created_at, text: `${x.source === 'auto' ? 'Morning' : 'Practice'} deposit split across Houses`, amt: x.amount_cents })),
    ...(p.data || []).map((x) => ({ at: x.created_at, text: `${x.status === 'paid' ? 'Paid' : 'Short on'} ${x.bill_name}`, amt: -x.paid_cents, short: x.status === 'short' })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 8);
  render();
}

function render() {
  const f = S.family;
  $('famName').textContent = f.name;
  $('todayLbl').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const founding = f.plan === 'founding';
  $('planBadge').textContent = founding ? 'Founding Castle' : 'Practice';
  $('planBadge').className = 'badge' + (founding ? '' : ' practice');
  $('btnBuy').classList.toggle('hide', founding || !cfg.features.stripe);
  const pr = cfg.pricing || { startCents: 2200, monthlyCents: 200 };
  $('btnBuy').textContent = pr.monthlyCents > 0 ? `Start for ${money(pr.startCents)} · ${money(pr.monthlyCents)}/mo` : `Own it for ${money(pr.startCents)}`;

  const need = requiredToday({ bills: S.bills, date: today });
  $('needToday').textContent = money(need);
  $('monthTotal').textContent = money(S.bills.reduce((a, b) => a + monthlyCents(b), 0));
  if (!$('depAmt').value) $('depAmt').value = ((f.daily_deposit_cents || need) / 100 || '').toString();
  $('dailyAmt').value = f.daily_deposit_cents ? (f.daily_deposit_cents / 100).toFixed(2) : '';
  $('autoOn').checked = !!f.auto_deposit;

  // Houses
  const sum = houseSummary({ houses: S.houses, bills: S.bills, date: today });
  const tgt = Object.fromEntries(S.targets.map((t) => [t.house_id, t]));
  $('houses').innerHTML = S.houses.map((h) => {
    const s = sum.find((x) => x.house_id === h.id) || {};
    const t = tgt[h.id];
    const bull = h.num === 13;
    return `<button type="button" class="house${bull ? ' bull' : ''}" data-h="${esc(h.id)}">
      <span class="lbl">${bull ? 'Bull 13 · whole economy' : 'House ' + String(h.num).padStart(2, '0')}</span>
      <span class="t">${esc(bull ? 'Economy line and surplus' : h.type)}</span>
      <span class="e">${money(h.envelope_cents)}</span>
      <span class="meta">${s.billCount ? `${s.billCount} bill${s.billCount > 1 ? 's' : ''} · ${money(s.monthlyCents)}/mo` : bull ? 'Extra money from each deposit lands here' : 'No bills yet'}</span>
      ${s.nextBill ? `<span class="meta">Next: ${esc(s.nextBill.name)} ${fmtDate(s.nextBill.next_due)}</span>` : ''}
      ${t && t.target_cents ? `<span class="meta">Today ${money(t.target_cents)} · bots ${money(t.bot_result_cents)}</span>` : ''}
    </button>`;
  }).join('');

  renderTargets(sum, tgt);
  renderActivity();
  renderChat();
  $('btnPlaid').disabled = !cfg.features.plaid; $('btnBal').disabled = !cfg.features.plaid;
  if (!cfg.features.plaid) $('balances').innerHTML = '<p class="meta">Account linking opens once the Plaid sandbox keys are added.</p>';
}

function renderTargets(sum, tgt) {
  const rows = S.houses.filter((h) => h.num !== 13).map((h) => {
    const s = sum.find((x) => x.house_id === h.id) || {};
    const t = tgt[h.id] || {};
    const target = t.target_cents ?? s.dailyShareCents ?? 0;
    const bot = t.bot_result_cents || 0;
    const gap = Math.max(0, target - bot);
    return { h, target, bot, gap };
  }).filter((r) => r.target > 0);
  if (!rows.length) { $('targets').innerHTML = '<p class="meta">Add bills to your Houses and their daily targets appear here.</p>'; return; }
  const tot = rows.reduce((a, r) => ({ target: a.target + r.target, bot: a.bot + r.bot, gap: a.gap + r.gap }), { target: 0, bot: 0, gap: 0 });
  $('targets').innerHTML = `<table><thead><tr><th>House</th><th class="n">Target</th><th class="n">Bots made</th><th class="n">Gap</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${String(r.h.num).padStart(2, '0')} ${esc(r.h.type)}</td><td class="n">${money(r.target)}</td><td class="n">${money(r.bot)}</td><td class="n ${r.gap ? 'gap' : 'ok'}">${r.gap ? money(r.gap) : 'met'}</td></tr>`).join('')}
    <tr><td><b>All Houses</b></td><td class="n">${money(tot.target)}</td><td class="n">${money(tot.bot)}</td><td class="n ${tot.gap ? 'gap' : 'ok'}">${tot.gap ? money(tot.gap) : 'met'}</td></tr></tbody></table>`;
}

function renderActivity() {
  $('activity').innerHTML = S.activity?.length
    ? `<table><tbody>${S.activity.map((a) => `<tr><td>${esc(a.text)}<br><span class="meta">${new Date(a.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></td><td class="n ${a.short ? 'gap' : ''}">${money(a.amt)}</td></tr>`).join('')}</tbody></table>`
    : '<p class="meta">Your first deposit will show up here.</p>';
}

// ---------- Deposit + split ----------
function showSplit(r) {
  const byHouse = Object.fromEntries(S.houses.map((h) => [h.id, h]));
  const lines = (r.plan?.allocations || []).reduce((m, a) => { m[a.house_id] = (m[a.house_id] || 0) + a.amount_cents; return m; }, {});
  const rows = Object.entries(lines).map(([hid, c]) => ({ h: byHouse[hid], c })).filter((x) => x.h).sort((a, b) => a.h.num - b.h.num);
  const paid = r.payments || [];
  $('splitOut').innerHTML = (r.deposit || rows.length ? `<table><thead><tr><th>Where today's ${money(r.plan?.depositCents || 0)} went</th><th class="n">Amount</th></tr></thead><tbody>
      ${rows.map((x) => `<tr><td>${x.h.num === 13 ? 'Bull 13 surplus' : String(x.h.num).padStart(2, '0') + ' ' + esc(x.h.type)}</td><td class="n">${money(x.c)}</td></tr>`).join('')}
    </tbody></table>` : '')
    + (r.plan?.shortfallCents ? `<p class="note">Short ${money(r.plan.shortfallCents)} today. The earliest bills were funded first.</p>` : '')
    + (paid.length ? `<p class="note">${paid.map((p) => `${p.status === 'paid' ? 'Paid' : 'Short on'} ${esc(p.bill_name)} (${money(p.paid_cents)} of ${money(p.amount_due_cents)})`).join('<br>')}</p>` : '');
}
$('depForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amountCents = toCents($('depAmt').value);
  if (!(amountCents > 0)) return say('appMsg', 'Enter an amount above $0.', 'err');
  say('appMsg', 'Splitting your deposit…');
  try {
    const r = await api('deposit', { method: 'POST', body: { familyId: S.family.id, amountCents } });
    say('appMsg', 'Split done. Every House got its share.', 'ok');
    await loadAll(); showSplit(r);
  } catch (err) { say('appMsg', err.message, 'err'); }
});
$('btnRunDay').addEventListener('click', async () => {
  say('appMsg', 'Checking for bills due today…');
  try {
    const r = await api('run-day', { method: 'POST', body: { familyId: S.family.id } });
    say('appMsg', r.payments?.length ? 'Due bills paid from their Houses.' : 'Nothing is due today.', 'ok');
    await loadAll(); showSplit(r);
  } catch (err) { say('appMsg', err.message, 'err'); }
});
$('autoForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const daily = $('dailyAmt').value ? toCents($('dailyAmt').value) : 0;
  if (!(daily >= 0)) return say('appMsg', 'Enter a daily amount of $0 or more.', 'err');
  const { data, error } = await sb.from('families').update({ daily_deposit_cents: daily, auto_deposit: $('autoOn').checked && daily > 0 }).eq('id', S.family.id).select().single();
  if (error) return say('appMsg', error.message, 'err');
  S.family = data;
  say('appMsg', data.auto_deposit ? `Saved. ${money(daily)} will be split across your Houses every morning.` : 'Saved.', 'ok');
  render();
});

// ---------- House dialog + bills ----------
let openHouse = null;
$('houses').addEventListener('click', (e) => {
  const b = e.target.closest('.house'); if (!b) return;
  openHouse = S.houses.find((h) => h.id === b.dataset.h);
  resetBillForm(); renderHouse(); $('houseDlg').showModal();
});
$('dlgClose').addEventListener('click', () => $('houseDlg').close());
function renderHouse() {
  const h = openHouse;
  $('dlgTitle').textContent = h.num === 13 ? 'Bull 13 · Economy line' : `House ${String(h.num).padStart(2, '0')} · ${h.type}`;
  $('dlgPurpose').textContent = `${h.purpose || ''} Set aside now: ${money(h.envelope_cents)}.`;
  const bills = S.bills.filter((b) => b.house_id === h.id);
  $('dlgBills').innerHTML = bills.length ? `<table><thead><tr><th>Bill</th><th>Due</th><th class="n">Amount</th><th class="n">Set aside</th><th></th></tr></thead><tbody>
    ${bills.map((b) => `<tr><td>${esc(b.name)}<br><span class="meta">${FREQ[b.frequency]}${b.pays_with ? ' · ' + esc(b.pays_with) : ''}${b.autopay ? ' · autopay' : ''}</span></td>
      <td>${fmtDate(b.next_due)}</td><td class="n">${money(b.amount_cents)}</td><td class="n">${money(b.funded_cents)}</td>
      <td><button class="btn small" type="button" data-edit="${esc(b.id)}">Edit</button> <button class="btn small" type="button" data-del="${esc(b.id)}">Remove</button></td></tr>`).join('')}</tbody></table>`
    : '<p class="meta">No bills in this House yet.</p>';
}
$('dlgBills').addEventListener('click', async (e) => {
  const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
  if (ed) {
    const b = S.bills.find((x) => x.id === ed.dataset.edit);
    $('billId').value = b.id; $('billName').value = b.name; $('billAmt').value = (b.amount_cents / 100).toFixed(2);
    $('billFreq').value = b.frequency; $('billDue').value = b.next_due; $('billPays').value = b.pays_with || ''; $('billAuto').checked = b.autopay;
    $('billSave').textContent = 'Save bill'; $('billCancel').classList.remove('hide');
  }
  if (del) {
    const b = S.bills.find((x) => x.id === del.dataset.del);
    if (!confirm(`Remove ${b.name} from this House?`)) return;
    const { error } = await sb.from('bills').delete().eq('id', b.id);
    if (error) return say('billMsg', error.message, 'err');
    await loadAll(); renderHouse();
  }
});
function resetBillForm() {
  $('billForm').reset(); $('billId').value = ''; $('billDue').value = today;
  $('billSave').textContent = 'Add bill'; $('billCancel').classList.add('hide'); say('billMsg', '');
}
$('billCancel').addEventListener('click', resetBillForm);
$('billForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = toCents($('billAmt').value), due = $('billDue').value, freq = $('billFreq').value;
  if (!(amount > 0)) return say('billMsg', 'Enter an amount above $0.', 'err');
  const row = {
    name: $('billName').value.trim(), amount_cents: amount, frequency: freq, next_due: due,
    due_day: freq === 'monthly' || freq === 'yearly' ? Number(due.slice(8, 10)) : null,
    pays_with: $('billPays').value.trim() || null, autopay: $('billAuto').checked,
  };
  const id = $('billId').value;
  const q = id ? sb.from('bills').update(row).eq('id', id) : sb.from('bills').insert({ ...row, family_id: S.family.id, house_id: openHouse.id });
  const { error } = await q;
  if (error) return say('billMsg', error.message, 'err');
  await loadAll(); renderHouse(); resetBillForm(); say('billMsg', 'Saved.', 'ok');
});

// ---------- Bot key ----------
$('btnBotKey').addEventListener('click', async () => {
  if (S.family.bot_token_hash && !confirm('Making a new bot key stops the old one from working. Continue?')) return;
  try {
    const r = await api('bot-token', { method: 'POST', body: { familyId: S.family.id } });
    S.family.bot_token_hash = 'set';
    $('botKeyOut').innerHTML = `<p class="note">Copy this key into your bots now. It is shown only once.</p><pre>${esc(r.token)}</pre>
      <p class="meta">Read today's targets: GET ${esc(location.origin)}/api/targets with header Authorization: Bearer &lt;key&gt;.<br>
      Report results: POST ${esc(location.origin)}/api/bot-results with {"date":"${today}","results":[{"house":1,"amount_cents":1250}]}.</p>`;
  } catch (err) { $('botKeyOut').innerHTML = `<p class="msg err">${esc(err.message)}</p>`; }
});

// ---------- Plaid ----------
function loadPlaidScript() {
  return new Promise((ok, bad) => {
    if (window.Plaid) return ok();
    const s = document.createElement('script');
    s.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js'; s.onload = ok; s.onerror = bad;
    document.head.appendChild(s);
  });
}
$('btnPlaid').addEventListener('click', async () => {
  try {
    await loadPlaidScript();
    const { link_token, linkToken } = await api('plaid-link-token', { method: 'POST', body: { familyId: S.family.id } });
    const handler = window.Plaid.create({
      token: link_token || linkToken,
      onSuccess: async (publicToken, meta) => {
        try {
          await api('plaid-exchange', { method: 'POST', body: { familyId: S.family.id, publicToken, institutionName: meta?.institution?.name || '' } });
          loadBalances();
        } catch (err) { say('appMsg', err.message, 'err'); }
      },
    });
    handler.open();
  } catch (err) { say('appMsg', err.message || 'Could not open account linking.', 'err'); }
});
$('btnBal').addEventListener('click', loadBalances);
async function loadBalances() {
  $('balances').innerHTML = '<p class="meta">Reading balances…</p>';
  try {
    const r = await api('plaid-balances?familyId=' + encodeURIComponent(S.family.id));
    const acc = r.accounts || [];
    $('balances').innerHTML = acc.length ? `<table><thead><tr><th>Account</th><th class="n">Balance</th><th class="n">Available</th></tr></thead><tbody>
      ${acc.map((a) => `<tr><td>${esc(a.institution || '')} ${esc(a.name)}${a.mask ? ' ··' + esc(a.mask) : ''}<br><span class="meta">${esc(a.subtype || a.type || '')}</span></td>
        <td class="n">${a.current == null ? '—' : money(Math.round(a.current * 100))}</td><td class="n">${a.available == null ? (a.limit == null ? '—' : 'limit ' + money(Math.round(a.limit * 100))) : money(Math.round(a.available * 100))}</td></tr>`).join('')}</tbody></table>`
      : '<p class="meta">No linked accounts yet.</p>';
  } catch (err) { $('balances').innerHTML = `<p class="msg err">${esc(err.message)}</p>`; }
}

// ---------- Stripe checkout ($22, test mode) ----------
async function startCheckout() {
  say('appMsg', 'Opening checkout…');
  try {
    const from = params.get('from') === 'wishopoly' ? 'wishopoly' : undefined;
    const { url } = await api('checkout', { method: 'POST', body: { familyId: S.family.id, from } });
    if (url && /^https:\/\/checkout\.stripe\.com\//.test(url)) location.href = url;
    else say('appMsg', 'Checkout could not open.', 'err');
  } catch (err) { say('appMsg', err.message, 'err'); }
}
$('btnBuy').addEventListener('click', startCheckout);
async function afterReturnFromCheckout() {
  const sid = params.get('paid');
  if (params.get('canceled')) say('appMsg', 'Checkout was canceled. Nothing was charged.');
  if (!sid) return;
  try {
    const r = await api('checkout-verify', { method: 'POST', body: { sessionId: sid } });
    if (r.paid) { S.family.plan = 'founding'; say('appMsg', 'Welcome, Founding Castle. Your Home Economy is yours.', 'ok'); }
    else say('appMsg', 'Payment is still processing.');
  } catch (err) { say('appMsg', err.message, 'err'); }
  history.replaceState(null, '', '/economy');
  const { data } = await sb.from('families').select('*').eq('id', S.family.id).single();
  if (data) S.family = data;
}

// ---------- Kings chat ----------
const KING_HINT = { cash: 'Ask the Cash King about your Houses…', credit: 'Ask the Credit King about paying cards back…', crypto: 'Ask the Crypto King about your daily targets…' };
document.querySelectorAll('[data-king]').forEach((b) => b.addEventListener('click', () => {
  S.king = b.dataset.king;
  document.querySelectorAll('[data-king]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
  $('chatIn').placeholder = KING_HINT[S.king]; renderChat();
}));
function renderChat() {
  const msgs = S.chats[S.king];
  $('chat').innerHTML = msgs.length
    ? msgs.map((m) => `<div class="bubble ${m.role === 'user' ? 'u' : 'a'}">${esc(m.content)}</div>`).join('')
    : `<p class="meta">${cfg.features.kings ? 'The ' + S.king[0].toUpperCase() + S.king.slice(1) + ' King knows your Houses and bills. Ask anything.' : 'The Kings can talk once the Claude API key is added in Vercel.'}</p>`;
  $('chat').scrollTop = 1e6;
}
$('chatForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('chatIn').value.trim(); if (!text) return;
  const king = S.king, msgs = S.chats[king];
  msgs.push({ role: 'user', content: text }); $('chatIn').value = ''; renderChat(); say('chatMsg', 'Thinking…');
  try {
    const r = await api('kings', { method: 'POST', body: { familyId: S.family.id, king, messages: msgs.slice(-12) } });
    msgs.push({ role: 'assistant', content: r.reply }); say('chatMsg', '');
  } catch (err) { msgs.pop(); say('chatMsg', err.message, 'err'); }
  renderChat();
});

boot();
