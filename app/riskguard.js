/* Edge Ledger: live link to the RiskGuard add-on in ATAS X (Windows app only).
   The add-on owns the rules. This page shows what it is enforcing and asks it to change settings;
   the add-on applies its own locks and change-window checks and may refuse. */
var RG = { link: 'unknown', reason: '', schema: null, version: '', accounts: [], sel: null, lastOk: 0, dirty: {}, busy: false, result: null, timer: null, fails: 0 };
const rgDesk = () => (window.desk && window.desk.riskGuard) ? window.desk : null;
const rgAcct = () => RG.accounts.find(a => a.account === RG.sel) || RG.accounts[0] || null;
const rgWords = k => String(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, c => c.toUpperCase());
const RG_REFUSAL = {
  Locked: 'RiskGuard is locked right now, so it kept the stricter setting.', OutsideWindow: 'RiskGuard only allows loosening inside its change window.',
  DailyWindowUsed: 'The change window for today has already been used.', AlreadyTraded: 'RiskGuard does not loosen rules after trading has started.',
  InPosition: 'You are in a position. RiskGuard does not loosen rules until you are flat.', NotAllowedOverLink: 'That setting can only be changed inside ATAS.',
  UnknownKey: 'RiskGuard does not know that setting. Update the app or the add-on.', BadValue: 'RiskGuard did not accept that value.',
  NoChart: 'No ATAS chart with RiskGuard is open for that account.', Timeout: 'RiskGuard did not answer in time. Check the values in ATAS.'
};
function rgFmt(v, def) {
  if (v == null || v === '') return '–';
  if (typeof v === 'boolean') return v ? 'On' : 'Off';
  if (typeof v === 'number') { const u = def?.unit; const n = Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(+v.toFixed(4)); return u === '$' ? (v < 0 ? '-$' : '$') + n.replace('-', '') : u && u !== 'null' ? `${n} ${u}` : n; }
  return def?.type === 'enum' ? rgWords(v) : String(v);
}
function rgWhen(iso) { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }); }
function rgLeft(iso) { const ms = new Date(iso) - Date.now(); if (!(ms > 0)) return null; const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h}h ${pad(m)}m` : `${m}:${pad(s % 60)}`; }
function rgSame(a, b) { return typeof a === 'number' || typeof b === 'number' ? Number(a) === Number(b) : String(a ?? '') === String(b ?? ''); }
function rgNice(t) { t = String(t || ''); return /[a-z]/.test(t) ? t : t.charAt(0) + t.slice(1).toLowerCase(); } // the add-on writes some states in capitals
function rgTone(a) { return a.blockReason || a.locked ? 'bad' : (a.managed === false || /off/i.test(a.enforcement || '')) ? 'warn' : 'ok'; }

/* ---------- talking to the add-on ---------- */
async function rgPoll() {
  const d = rgDesk(); if (!d) { RG.link = 'none'; return; }
  let r; try { r = await d.riskGuard('status'); } catch { r = { linked: false, reason: 'offline' }; }
  if (r && r.linked && r.data && r.data.ok && Array.isArray(r.data.accounts)) {
    const was = RG.link; RG.link = 'on'; RG.fails = 0; RG.lastOk = Date.now(); RG.accounts = r.data.accounts;
    if (!rgAcct() || !RG.sel) RG.sel = (RG.accounts.find(a => a.managed) || RG.accounts[0] || {}).account || null;
    if (!RG.schema || RG.version !== r.data.version) { RG.version = r.data.version || ''; try { const s = await d.riskGuard('schema'); if (s.linked && s.data?.ok && Array.isArray(s.data.settings)) RG.schema = s.data.settings; } catch { /* keep the old one */ } rgPaint(true); }
    else rgPaint(was !== 'on');
  } else {
    RG.fails++; const was = RG.link; RG.reason = r?.reason || 'offline';
    RG.link = RG.reason === 'nofile' ? 'nofile' : RG.reason === 'auth' ? 'auth' : 'offline';
    if (was !== RG.link) rgPaint(true);
  }
  updateBadge();
}
function rgSchedule() {
  clearTimeout(RG.timer); if (!rgDesk()) return;
  const wait = document.hidden ? 15000 : RG.link === 'on' ? (S.view === 'risk' ? 2000 : 6000) : (S.view === 'risk' ? 4000 : 20000);
  RG.timer = setTimeout(async () => { await rgPoll(); rgSchedule(); }, wait);
}

/* ---------- page ---------- */
function rgMount() { const box = $('#rgLive'); if (!box) return; box.innerHTML = `<div id="rgHead"></div><div id="rgStatus"></div><div id="rgForm"></div>`; rgPaint(true); if (rgDesk()) { rgPoll(); rgSchedule(); } else RG.link = 'none'; }
function rgPaint(full) {
  if (S.view !== 'risk' || !$('#rgHead')) return;
  rgPaintHead(); rgPaintStatus();
  const form = $('#rgForm'), editing = Object.keys(RG.dirty).length || (form && form.contains(document.activeElement));
  if (full || !editing) rgPaintForm();
}
function rgPaintHead() {
  const h = $('#rgHead'); let html;
  if (!rgDesk() || RG.link === 'none') html = `<div class="card rg-off"><h3>RiskGuard add-on</h3><p class="note">Live RiskGuard status and settings work in the Windows app on the PC that runs ATAS X. This device shows the journal limits below.</p></div>`;
  else if (RG.link === 'on') html = `<div class="rg-bar"><span class="badge ok">Connected to RiskGuard ${esc(RG.version)}</span>
      ${RG.accounts.length > 1 ? `<div class="seg" id="rgAccts">${RG.accounts.map(a => `<button data-acc="${esc(a.account)}" class="${a.account === rgAcct()?.account ? 'on' : ''}">${esc(a.account)}</button>`).join('')}</div>` : ''}
      <span class="note">Changes go through RiskGuard's own locks. It can refuse.</span></div>`;
  else if (RG.link === 'unknown') html = `<div class="card rg-off"><h3>RiskGuard add-on</h3><p class="note">Looking for RiskGuard…</p></div>`;
  else {
    const msg = RG.link === 'nofile' ? ['Control link is not switched on', 'In ATAS X, open the Risk Guard settings on your chart and switch on <b>Control link (Edge Ledger)</b>. This page connects by itself a few seconds later. If that setting is not there, RiskGuard needs its control link update first.']
      : RG.link === 'auth' ? ['RiskGuard did not accept this app', 'In the Risk Guard settings in ATAS X, switch <b>Control link (Edge Ledger)</b> off and on again.']
      : ['RiskGuard is not running', 'Open ATAS X with a chart that has Risk Guard on it. This page reconnects by itself.' + (RG.lastOk ? ` Last connected ${new Date(RG.lastOk).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : '')];
    html = `<div class="card rg-off"><h3>RiskGuard add-on<span class="hint"><span class="badge warn">Not connected</span></span></h3><p><b>${msg[0]}</b></p><p class="note">${msg[1]}</p></div>`;
  }
  h.innerHTML = html;
  $$('#rgAccts button').forEach(b => b.onclick = () => { if (Object.keys(RG.dirty).length && !confirm('Discard the changes you have not applied?')) return; RG.sel = b.dataset.acc; RG.dirty = {}; RG.result = null; rgPaint(true); updateBadge(); });
}
function rgTotals(a) {
  const t = a.totals || {}, cell = (k, label) => t[k] ? `<div class="stat"><div class="l">${label}</div><div class="v ${cls(t[k].pnl)}">${money(t[k].pnl || 0)}</div><div class="note">${t[k].trades ?? 0} trade${t[k].trades === 1 ? '' : 's'}</div></div>` : '';
  return cell('session', 'This session') + cell('day', 'Today') + cell('week', 'This week');
}
function rgPaintStatus() {
  const box = $('#rgStatus'), a = rgAcct(); if (!box) return;
  if (RG.link !== 'on' || !a) { box.innerHTML = RG.link === 'on' ? `<div class="card mt"><p class="note">RiskGuard is running but no account is on a chart yet.</p></div>` : ''; return; }
  const cool = a.cooldownUntil && rgLeft(a.cooldownUntil), locks = (a.locks || []).filter(l => !l.until || new Date(l.until) > Date.now());
  const hr = Object.entries(a.headroom || {}), unitOf = k => /loss|profit|pnl|usd|giveback|goal/i.test(k) ? { unit: '$' } : null;
  const bars = hr.filter(([, v]) => v && typeof v === 'object' && v.maximum > 0).map(([k, v]) => meter(`${esc(rgWords(k))}|${esc(rgFmt(v.used ?? 0, unitOf(k)))} / ${esc(rgFmt(v.maximum, unitOf(k)))}`, v.used ?? 0, v.maximum, true)).join('');
  const head = hr.filter(([, v]) => v != null && typeof v !== 'object');
  const live = a.isSim === false;
  box.innerHTML = `<div class="grid two mt">
    <div class="card"><h3>${esc(a.account)}${a.instrument ? ' · ' + esc(a.instrument) : ''}<span class="hint">${live ? '<span class="badge bad">Live account</span>' : a.isSim ? 'Sim account' : ''}</span></h3>
      <div class="status-big"><span class="badge ${rgTone(a)}">${esc(rgNice(a.status) || (a.managed ? 'Managed' : 'Not managed'))}</span>${a.totals?.day ? `<span class="pnlbig ${cls(a.totals.day.pnl)}">${money(a.totals.day.pnl || 0)}</span>` : ''}</div>
      ${a.blockReason ? `<div class="lockbar">🔒 ${a.status && a.status.toLowerCase().includes(String(a.blockReason).toLowerCase()) ? esc(rgNice(a.status)) : esc(rgWords(a.blockReason)) + (a.status ? ' · ' + esc(rgNice(a.status)) : '')}. New entries are blocked; exits always pass.</div>` : ''}
      <div class="kstrip">${rgTotals(a)}</div>
      <div class="rg-facts">
        <div><span>Enforcement</span><b>${esc(rgWords(a.enforcement || '–'))}</b></div>
        <div><span>Position</span><b>${a.inPosition ? 'In a position' : 'Flat'}</b></div>
        <div><span>Settings</span><b>${a.locked ? 'Locked' : 'Open to changes'}</b></div>
        <div><span>Losses in a row</span><b>${a.consecutiveLosses ?? 0}</b></div>
        ${cool ? `<div><span>Cooldown</span><b class="neg">${cool} left</b></div>` : ''}
      </div>
    </div>
    <div class="card"><h3>Limits used<span class="hint">From RiskGuard</span></h3>
      ${bars}${head.length ? `<div class="rg-facts one">${head.map(([k, v]) => `<div><span>${esc(rgWords(k))}</span><b>${esc(rgFmt(v, unitOf(k)))}</b></div>`).join('')}</div>` : ''}${bars || head.length ? '' : '<p class="note">No limits are set.</p>'}
      ${locks.length ? `<h3 style="margin-top:14px">Locks</h3><div class="rg-facts one">${locks.map(l => `<div><span>${esc(rgWords(l.name || 'Lock'))}</span><b>${l.until ? 'until ' + esc(rgWhen(l.until)) : 'active'}</b></div>`).join('')}</div>` : ''}
    </div></div>`;
}
function rgField(def, a) {
  const k = def.key, cur = a.values ? a.values[k] : undefined, v = k in RG.dirty ? RG.dirty[k] : cur;
  const force = a.inForce && k in a.inForce && !rgSame(a.inForce[k], cur) ? `<em class="rg-force" title="RiskGuard refused or delayed the requested value">In force: ${esc(rgFmt(a.inForce[k], def))}</em>` : '';
  const lab = esc(def.label || rgWords(k)), at = `data-rg="${esc(k)}" title="${esc(def.help || '')}"`, dc = k in RG.dirty ? ' rg-dirty' : '';
  if (def.type === 'bool') return `<label class="check${dc}"><input type="checkbox" ${at} ${v ? 'checked' : ''}> ${lab}${force}</label>`;
  if (def.type === 'enum') return `<label class="${dc}">${lab}<select ${at}>${(def.options || []).map(o => `<option value="${esc(o)}" ${String(v) === String(o) ? 'selected' : ''}>${esc(rgWords(o))}</option>`).join('')}</select>${force}</label>`;
  if (def.type === 'number' || def.type === 'integer') return `<label class="${dc}">${lab}<input type="number" ${at} value="${esc(v ?? '')}" ${def.min != null ? `min="${def.min}"` : ''} ${def.max != null ? `max="${def.max}"` : ''} step="${def.step ?? (def.type === 'integer' ? 1 : 'any')}">${force}</label>`;
  return `<label class="${dc}">${lab}<input type="${def.type === 'time' ? 'time' : 'text'}" ${at} value="${esc(v ?? '')}">${force}</label>`;
}
function rgPaintForm() {
  const box = $('#rgForm'), a = rgAcct(); if (!box) return;
  if (RG.link !== 'on' || !a || !RG.schema) { box.innerHTML = ''; return; }
  const can = d => !d.readOnly && a.values && a.values[d.key] !== undefined && a.values[d.key] !== null;
  const groups = []; for (const d of RG.schema.filter(can)) { const g = String(d.group || 'Settings').replace(/^\d+\.\s*/, ''); let e = groups.find(x => x.g === g); if (!e) groups.push(e = { g, items: [] }); e.items.push(d); }
  const fixed = RG.schema.filter(d => !can(d) && a.values && a.values[d.key] != null && a.values[d.key] !== '');
  const n = Object.keys(RG.dirty).length, res = RG.result;
  box.innerHTML = `<div class="card mt"><h3>RiskGuard settings · ${esc(a.account)}<span class="hint">${a.locked ? 'Locked: only tightening is accepted' : 'Loosening is checked by RiskGuard'}</span></h3>
    ${res ? `<div class="${res.ok ? 'rg-ok' : 'lockbar'}">${res.ok ? '✓' : '✕'} ${esc(res.message)}</div>` : ''}
    ${groups.map(g => `<div class="rg-group">${esc(g.g)}</div><div class="form">${g.items.map(d => rgField(d, a)).join('')}</div>`).join('')}
    <div class="toolbar rg-apply"><button id="rgApply" ${n && !RG.busy ? '' : 'disabled'}>${RG.busy ? 'Sending…' : n ? `Send ${n} change${n > 1 ? 's' : ''} to RiskGuard` : 'No changes'}</button>
      ${n ? '<button class="ghost" id="rgDiscard">Discard</button>' : ''}</div>
    ${fixed.length ? `<details class="matched" id="rgFixed" ${RG.fixedOpen ? 'open' : ''}><summary>${fixed.length} settings that can only be changed inside ATAS 🔒</summary><div class="rg-facts" style="margin-top:8px">${fixed.map(d => `<div><span>${esc(d.label || rgWords(d.key))}</span><b>${esc(rgFmt(a.values[d.key], d))}</b></div>`).join('')}</div></details>` : ''}</div>`;
  if ($('#rgFixed')) $('#rgFixed').ontoggle = () => { RG.fixedOpen = $('#rgFixed').open; };
  $$('[data-rg]', box).forEach(el => el.oninput = el.onchange = () => {
    const k = el.dataset.rg, def = RG.schema.find(d => d.key === k), cur = a.values?.[k];
    let v = el.type === 'checkbox' ? el.checked : (def.type === 'number' || def.type === 'integer') ? (el.value === '' ? null : Number(el.value)) : el.value;
    if (v === null || rgSame(v, cur)) delete RG.dirty[k]; else RG.dirty[k] = v;
    el.closest('label').classList.toggle('rg-dirty', k in RG.dirty); RG.result = null;
    const m = Object.keys(RG.dirty).length, b = $('#rgApply'); b.disabled = !m; b.textContent = m ? `Send ${m} change${m > 1 ? 's' : ''} to RiskGuard` : 'No changes';
    if (!!m !== !!$('#rgDiscard')) { if (m) b.insertAdjacentHTML('afterend', '<button class="ghost" id="rgDiscard">Discard</button>'), $('#rgDiscard').onclick = rgDiscard; else $('#rgDiscard').remove(); }
  });
  if ($('#rgDiscard')) $('#rgDiscard').onclick = rgDiscard;
  $('#rgApply').onclick = rgConfirm;
}
function rgDiscard() { RG.dirty = {}; RG.result = null; rgPaintForm(); }
function rgConfirm() {
  const a = rgAcct(), keys = Object.keys(RG.dirty); if (!a || !keys.length) return;
  const rows = keys.map(k => { const d = RG.schema.find(x => x.key === k) || { key: k }; return `<tr><td>${esc(d.label || rgWords(k))}</td><td class="num">${esc(rgFmt(a.values?.[k], d))}</td><td class="num"><b>${esc(rgFmt(RG.dirty[k], d))}</b></td></tr>`; }).join('');
  openModal(`<h2>Send to RiskGuard?</h2>
    ${a.isSim === false ? `<div class="lockbar">This is a <b>live account</b> (${esc(a.account)}).</div>` : ''}
    <div class="tablewrap"><table><tr><th>Setting</th><th class="num">Now</th><th class="num">New</th></tr>${rows}</table></div>
    <p class="note" style="margin-top:12px">RiskGuard decides. If a change loosens a rule while it is locked or you are in a position, it keeps the stricter value.</p>
    <div class="toolbar" style="margin:16px 0 0;justify-content:flex-end"><button class="ghost" id="rgNo">Cancel</button><button id="rgYes">Send changes</button></div>`);
  $('#rgNo').onclick = closeModal; $('#rgYes').onclick = () => { closeModal(); rgSend(); };
}
async function rgSend() {
  const a = rgAcct(), d = rgDesk(); if (!a || !d || RG.busy) return;
  RG.busy = true; rgPaintForm(); let r;
  try { r = await d.riskGuard('rules', { account: a.account, changes: { ...RG.dirty } }); } catch { r = { linked: false }; }
  RG.busy = false;
  if (!r || !r.linked || !r.data) { RG.result = { ok: false, message: 'RiskGuard could not be reached. Nothing was changed.' }; rgPaintForm(); return; }
  const res = r.data, ok = res.ok === true && (!res.refusal || res.refusal === 'None');
  if (res.account && res.account.account) { const i = RG.accounts.findIndex(x => x.account === res.account.account); if (i >= 0) RG.accounts[i] = res.account; }
  RG.result = { ok, message: ok ? (res.message || 'RiskGuard accepted the change.') : (res.message || RG_REFUSAL[res.refusal] || 'RiskGuard refused the change.') };
  RG.dirty = {}; rgPaint(true); toast(ok ? 'RiskGuard updated' : 'RiskGuard refused the change'); rgPoll();
}

/* ---------- sidebar: show the add-on's live state when connected ---------- */
const _rgUpdateBadge = updateBadge;
updateBadge = function () {
  const a = RG.link === 'on' ? rgAcct() : null, title = $('#sideRiskTitle');
  if (!a) { if (title) title.textContent = 'Journal limits · today'; return _rgUpdateBadge(); }
  if (title) title.textContent = 'RiskGuard · live';
  const b = $('#riskBadge'), day = a.totals?.day; b.className = 'badge ' + rgTone(a);
  const cool = a.cooldownUntil && rgLeft(a.cooldownUntil);
  b.textContent = cool ? 'Cooldown' : a.locked || a.blockReason ? 'Locked' : a.managed === false ? 'Not managed' : 'Active';
  $('#sideRiskBody').innerHTML = `${day ? `<div class="pnlbig ${cls(day.pnl)}" style="font-size:18px;font-weight:700;margin-top:8px">${money(day.pnl || 0)}</div>` : ''}
    <div class="note" style="margin-top:4px">${esc(a.account)}${day ? ` · ${day.trades ?? 0} trade${day.trades === 1 ? '' : 's'}` : ''}${a.inPosition ? ' · in position' : ''}${a.status ? `<br>${esc(rgNice(a.status))}` : cool ? `<br>Cooldown ${cool}` : ''}</div>`;
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && rgDesk()) { rgPoll(); rgSchedule(); } });
if (rgDesk()) setTimeout(() => { rgPoll(); rgSchedule(); }, 1500);
