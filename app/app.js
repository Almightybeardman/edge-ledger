/* Edge Ledger — offline trading journal. All data stays in this browser (IndexedDB). */
'use strict';

/* ---------- storage ---------- */
const DB_NAME = 'edge-ledger', DB_VER = 1;
let db;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('trades')) d.createObjectStore('trades', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('shots')) d.createObjectStore('shots', { keyPath: 'id' }).createIndex('tradeId', 'tradeId');
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function tx(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode), s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => res(out && 'result' in out ? out.result : out);
    t.onerror = () => rej(t.error);
  });
}
const dbAll = s => tx(s, 'readonly', st => st.getAll());
const dbPut = (s, v, k) => tx(s, 'readwrite', st => k === undefined ? st.put(v) : st.put(v, k));
const dbDel = (s, k) => tx(s, 'readwrite', st => st.delete(k));
const dbGet = (s, k) => tx(s, 'readonly', st => st.get(k));
const dbClear = s => tx(s, 'readwrite', st => st.clear());

/* ---------- state ---------- */
const DEFAULT_POINT_VALUES = { ES: 50, MES: 5, NQ: 20, MNQ: 2, YM: 5, MYM: 0.5, RTY: 50, M2K: 5, CL: 1000, MCL: 100, GC: 100, MGC: 10, SI: 5000, ZB: 1000, ZN: 1000, '6E': 125000 };
const DEFAULT_RISK = {
  accountName: 'Main account', lossLimit: 500, profitTarget: 1000, includeCommissions: true,
  maxTradesPerDay: 6, consecutiveLossesLimit: 3, lossThreshold: 0, resetTime: '17:00',
  responseMode: 'Reduce Only', changeMode: 'AnyTime', passphrase: '', maxContracts: 0,
  accountSize: 50000, evalTarget: 3000, maxDrawdown: 2000, trailingDrawdown: true, enabled: true
};
const S = {
  trades: [], shots: [], settings: { pointValues: { ...DEFAULT_POINT_VALUES }, setups: ['Breakout', 'Pullback', 'Reversal', 'Range fade'], regimes: ['Trend', 'Range', 'Volatile', 'News'] },
  risk: { ...DEFAULT_RISK }, view: 'dashboard', sort: { key: 'ts', dir: -1 }, calMonth: null, riskUnlocked: false
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ---------- helpers ---------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v, sign = true) => (v < 0 ? '-' : sign && v > 0 ? '+' : '') + '$' + Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
const num = v => { const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1')); return isFinite(n) ? n : null; };
const pad = n => String(n).padStart(2, '0');
const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2600); }
function rootSymbol(instr) { const s = String(instr || '').toUpperCase().trim(); const m = s.match(/^([A-Z0-9]+?)([FGHJKMNQUVXZ]\d{1,2})?(?:[\s@.:-].*)?$/); return m ? m[1] : s; }
function pointValue(instr) { const pv = S.settings.pointValues; const r = rootSymbol(instr); return pv[r] ?? pv[String(instr).toUpperCase()] ?? 1; }

/* ---------- trade math ---------- */
function grossPnl(t) {
  if (t.pnlOverride !== null && t.pnlOverride !== undefined && t.pnlOverride !== '') return Number(t.pnlOverride) + (Number(t.fees) || 0);
  if (t.entry == null || t.exit == null || !t.qty) return 0;
  const dir = t.side === 'Short' ? -1 : 1;
  return (t.exit - t.entry) * dir * t.qty * (t.pointValue || pointValue(t.instrument));
}
function netPnl(t) { return grossPnl(t) - (Number(t.fees) || 0); }
function riskPnl(t) { return S.risk.includeCommissions ? netPnl(t) : grossPnl(t); }
function rMultiple(t) {
  if (t.stop == null || t.entry == null || !t.qty) return null;
  const risk = Math.abs(t.entry - t.stop) * t.qty * (t.pointValue || pointValue(t.instrument));
  return risk > 0 ? netPnl(t) / risk : null;
}
const tradeTs = t => `${t.date}T${t.time || '00:00'}`;

/* ---------- risk session day ---------- */
/* ATAS resets at a Central Time clock time; trade times are your computer's local time. */
function ctToLocalOffsetMin() {
  const now = new Date(), parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour12: false, hour: '2-digit', minute: '2-digit' }).formatToParts(now).map(p => [p.type, p.value]));
  const ct = (+parts.hour % 24) * 60 + +parts.minute, loc = now.getHours() * 60 + now.getMinutes();
  return ((loc - ct + 720 + 1440) % 1440) - 720;
}
function resetLocalMin() { const [rh, rm] = (S.risk.resetTime || '17:00').split(':').map(Number); return ((rh * 60 + rm + ctToLocalOffsetMin()) % 1440 + 1440) % 1440; }
function sessionDay(t) {
  const [h, m] = (t.time || '00:00').split(':').map(Number);
  if (h * 60 + m >= resetLocalMin()) { const d = new Date(t.date + 'T12:00'); d.setDate(d.getDate() + 1); return isoDate(d); }
  return t.date;
}
function currentSessionDay() {
  const now = new Date();
  return sessionDay({ date: isoDate(now), time: `${pad(now.getHours())}:${pad(now.getMinutes())}` });
}
function evalSession(trades) {
  const r = S.risk; const list = [...trades].sort((a, b) => tradeTs(a).localeCompare(tradeTs(b)));
  let pnl = 0, streak = 0, maxStreak = 0; const breaches = [];
  list.forEach((t, i) => {
    const p = riskPnl(t); pnl += p;
    if (p < 0 && Math.abs(p) >= (Number(r.lossThreshold) || 0)) { streak++; maxStreak = Math.max(maxStreak, streak); } else if (p > 0) streak = 0;
    if (r.maxContracts > 0 && t.qty > r.maxContracts) breaches.push({ t, why: `Size ${t.qty} over max ${r.maxContracts}` });
    if (r.lossLimit > 0 && pnl <= -r.lossLimit && !breaches.some(b => b.kind === 'loss')) breaches.push({ t, kind: 'loss', why: 'Daily loss limit hit' });
    if (r.maxTradesPerDay > 0 && i + 1 > r.maxTradesPerDay) breaches.push({ t, why: `Trade #${i + 1} over max ${r.maxTradesPerDay}/day` });
    if (r.consecutiveLossesLimit > 0 && streak > r.consecutiveLossesLimit) breaches.push({ t, why: `Loss streak ${streak} over limit` });
  });
  let status = 'Active', cls = 'ok', reasons = [];
  if (r.lossLimit > 0 && pnl <= -r.lossLimit) reasons.push(`Loss limit reached (${money(pnl)})`);
  if (r.maxTradesPerDay > 0 && list.length >= r.maxTradesPerDay) reasons.push(`Max trades reached (${list.length}/${r.maxTradesPerDay})`);
  if (r.consecutiveLossesLimit > 0 && streak >= r.consecutiveLossesLimit) reasons.push(`Consecutive losses limit (${streak})`);
  if (reasons.length) { status = 'Blocked'; cls = 'bad'; }
  else if (r.profitTarget > 0 && pnl >= r.profitTarget) { status = 'Target'; cls = 'ok'; reasons.push('Daily profit target reached'); }
  else if (r.lossLimit > 0 && pnl <= -0.75 * r.lossLimit) { status = 'Warning'; cls = 'warn'; reasons.push('Within 25% of loss limit'); }
  if (!r.enabled) { status = 'Off'; cls = ''; }
  return { pnl, count: list.length, streak, maxStreak, status, cls, reasons, breaches };
}
function breachMap() {
  const byDay = {}; S.trades.forEach(t => (byDay[sessionDay(t)] ||= []).push(t));
  const m = new Map(); const days = [];
  for (const [d, ts] of Object.entries(byDay)) {
    const e = evalSession(ts);
    e.breaches.forEach(b => m.set(b.t.id, [...(m.get(b.t.id) || []), b.why]));
    days.push({ day: d, ...e });
  }
  return { m, days: days.sort((a, b) => b.day.localeCompare(a.day)) };
}
function evaluationState() {
  const r = S.risk; const list = [...S.trades].sort((a, b) => tradeTs(a).localeCompare(tradeTs(b)));
  let bal = Number(r.accountSize) || 0, peak = bal; const start = bal;
  list.forEach(t => { bal += netPnl(t); peak = Math.max(peak, bal); });
  const floor = r.trailingDrawdown ? Math.min(peak - r.maxDrawdown, start) : start - r.maxDrawdown;
  return { bal, peak, floor, profit: bal - start, buffer: bal - floor };
}

/* ---------- filters ---------- */
function filtered() {
  const f = { from: $('#fFrom').value, to: $('#fTo').value, ins: $('#fInstrument').value, setup: $('#fSetup').value, tag: $('#fTag').value, side: $('#fSide').value, rules: $('#fRules').value };
  return S.trades.filter(t => (!f.from || t.date >= f.from) && (!f.to || t.date <= f.to) && (!f.ins || rootSymbol(t.instrument) === f.ins)
    && (!f.setup || t.setup === f.setup) && (!f.tag || (t.tags || []).includes(f.tag)) && (!f.side || t.side === f.side)
    && (!f.rules || (f.rules === 'yes' ? t.rulesFollowed !== false : t.rulesFollowed === false)));
}
function refreshFilterOptions() {
  const fill = (sel, vals) => { const el = $(sel), cur = el.value; el.innerHTML = '<option value="">All</option>' + [...new Set(vals)].filter(Boolean).sort().map(v => `<option>${esc(v)}</option>`).join(''); el.value = cur; };
  fill('#fInstrument', S.trades.map(t => rootSymbol(t.instrument)));
  fill('#fSetup', [...S.settings.setups, ...S.trades.map(t => t.setup)]);
  fill('#fTag', S.trades.flatMap(t => t.tags || []));
}

/* ---------- stats ---------- */
function stats(list) {
  const pn = list.map(netPnl), wins = pn.filter(p => p > 0), losses = pn.filter(p => p < 0);
  const sum = a => a.reduce((x, y) => x + y, 0);
  const gw = sum(wins), gl = -sum(losses), net = sum(pn);
  let eq = 0, peak = 0, mdd = 0;
  [...list].sort((a, b) => tradeTs(a).localeCompare(tradeTs(b))).forEach(t => { eq += netPnl(t); peak = Math.max(peak, eq); mdd = Math.max(mdd, peak - eq); });
  const rs = list.map(rMultiple).filter(r => r !== null);
  const byDay = {}; list.forEach(t => byDay[t.date] = (byDay[t.date] || 0) + netPnl(t));
  const dayVals = Object.values(byDay);
  return {
    n: list.length, net, wins: wins.length, losses: losses.length, winRate: list.length ? wins.length / list.length : 0,
    pf: gl ? gw / gl : (gw ? Infinity : 0), avgWin: wins.length ? gw / wins.length : 0, avgLoss: losses.length ? -gl / losses.length : 0,
    expectancy: list.length ? net / list.length : 0, mdd, avgR: rs.length ? sum(rs) / rs.length : null,
    fees: sum(list.map(t => Number(t.fees) || 0)), best: Math.max(0, ...pn), worst: Math.min(0, ...pn),
    greenDays: dayVals.filter(v => v > 0).length, tradingDays: dayVals.length, consistency: dayVals.length && net > 0 ? Math.max(...dayVals) / net : null
  };
}
function groupBy(list, keyFn) {
  const g = {}; list.forEach(t => { const ks = [].concat(keyFn(t)); ks.forEach(k => (g[k ?? '—'] ||= []).push(t)); });
  return Object.entries(g).map(([k, ts]) => ({ k, ...stats(ts) }));
}

/* ---------- charts (canvas) ---------- */
const C = { good: '#2fd39a', bad: '#ff5d6c', acc: '#7c6cff', acc2: '#38bdf8', grid: 'rgba(138,147,168,.12)', txt: '#6f7890' };
function tip(e, html) { const t = $('#tip'); if (!html) return t.classList.add('hidden'); t.innerHTML = html; t.classList.remove('hidden'); t.style.left = Math.min(innerWidth - t.offsetWidth - 8, e.clientX + 14) + 'px'; t.style.top = (e.clientY - 40) + 'px'; }
function setupCanvas(c) { const r = c.getBoundingClientRect(), d = devicePixelRatio || 1; c.width = r.width * d; c.height = r.height * d; const x = c.getContext('2d'); x.scale(d, d); return [x, r.width, r.height]; }
function lineChart(c, pts, opts = {}) {
  const [x, W, H] = setupCanvas(c); const P = 52, B = 26;
  x.font = '11px Inter, Segoe UI, system-ui';
  if (pts.length < 1) { x.fillStyle = C.txt; x.fillText('No data yet', W / 2 - 30, H / 2); return; }
  const ys = pts.map(p => p.y);
  let lo = opts.noZero ? Math.min(...ys, opts.floor ?? Infinity) : Math.min(0, ...ys), hi = opts.noZero ? Math.max(...ys) : Math.max(0, ...ys);
  const padv = (hi - lo) * 0.08 || 1; lo -= opts.noZero || lo < 0 ? padv : 0; hi += padv; const span = hi - lo;
  const X = i => P + (W - P - 12) * (pts.length === 1 ? 0.5 : i / (pts.length - 1)), Y = v => 12 + (H - 12 - B) * (1 - (v - lo) / span);
  const draw = hover => {
    x.clearRect(0, 0, W, H);
    for (let i = 0; i <= 4; i++) { const v = lo + span * i / 4; x.strokeStyle = C.grid; x.beginPath(); x.moveTo(P, Y(v)); x.lineTo(W - 12, Y(v)); x.stroke(); x.fillStyle = C.txt; x.fillText(fmtShort(v), 4, Y(v) + 4); }
    if (!opts.noZero) { x.strokeStyle = 'rgba(138,147,168,.4)'; x.setLineDash([4, 4]); x.beginPath(); x.moveTo(P, Y(0)); x.lineTo(W - 12, Y(0)); x.stroke(); x.setLineDash([]); }
    const path = () => { x.beginPath(); pts.forEach((p, i) => { if (!i) return x.moveTo(X(i), Y(p.y)); const xm = (X(i - 1) + X(i)) / 2; x.bezierCurveTo(xm, Y(pts[i - 1].y), xm, Y(p.y), X(i), Y(p.y)); }); };
    const last = pts[pts.length - 1].y, col = opts.color || (last >= (opts.noZero ? pts[0].y : 0) ? C.good : C.bad);
    const g = x.createLinearGradient(0, 12, 0, H - B); g.addColorStop(0, col + '55'); g.addColorStop(1, col + '00');
    path(); x.lineTo(X(pts.length - 1), H - B); x.lineTo(X(0), H - B); x.closePath(); x.fillStyle = g; x.fill();
    path(); x.strokeStyle = col; x.lineWidth = 2.2; x.shadowColor = col + '88'; x.shadowBlur = 10; x.stroke(); x.shadowBlur = 0; x.lineWidth = 1;
    if (opts.floor != null) { x.strokeStyle = C.bad; x.setLineDash([6, 4]); x.beginPath(); x.moveTo(P, Y(opts.floor)); x.lineTo(W - 12, Y(opts.floor)); x.stroke(); x.setLineDash([]); x.fillStyle = C.bad; x.fillText('Drawdown floor', W - 110, Y(opts.floor) - 6); }
    x.fillStyle = C.txt; if (pts[0].label) { x.fillText(pts[0].label, P, H - 6); const l = pts[pts.length - 1].label; x.fillText(l, W - 12 - x.measureText(l).width, H - 6); }
    if (hover != null) { const hx = X(hover), hy = Y(pts[hover].y); x.strokeStyle = 'rgba(238,241,247,.25)'; x.beginPath(); x.moveTo(hx, 12); x.lineTo(hx, H - B); x.stroke();
      x.fillStyle = '#0a0d13'; x.beginPath(); x.arc(hx, hy, 5, 0, 7); x.fill(); x.strokeStyle = col; x.lineWidth = 2.5; x.stroke(); x.lineWidth = 1; }
  };
  draw();
  c.onmousemove = e => { const r = c.getBoundingClientRect(), i = Math.max(0, Math.min(pts.length - 1, Math.round((e.clientX - r.left - P) / (W - P - 12) * (pts.length - 1)))); draw(i); tip(e, `<b>${money(pts[i].y, !opts.noZero)}</b>${pts[i].label ? ` <span class="note">${esc(pts[i].label)}${pts[i].sub ? ' · ' + esc(pts[i].sub) : ''}</span>` : ''}`); };
  c.onmouseleave = e => { draw(); tip(e); };
}
function barChart(c, items) {
  const [x, W, H] = setupCanvas(c); const P = 52, B = 26;
  x.font = '11px Inter, Segoe UI, system-ui';
  if (!items.length) { x.fillStyle = C.txt; x.fillText('No data yet', W / 2 - 30, H / 2); return; }
  const vs = items.map(i => i.v); let lo = Math.min(0, ...vs), hi = Math.max(0, ...vs); const pd = (hi - lo) * 0.08 || 1; if (lo < 0) lo -= pd; hi += pd; const span = hi - lo;
  const Y = v => 12 + (H - 12 - B) * (1 - (v - lo) / span), bw = (W - P - 12) / items.length;
  const rr = (x0, y0, w, h, r) => { r = Math.min(r, Math.abs(h) / 2, w / 2); x.beginPath(); x.roundRect ? x.roundRect(x0, y0, w, h, r) : x.rect(x0, y0, w, h); x.fill(); };
  const draw = hover => {
    x.clearRect(0, 0, W, H);
    for (let i = 0; i <= 4; i++) { const v = lo + span * i / 4; x.strokeStyle = C.grid; x.beginPath(); x.moveTo(P, Y(v)); x.lineTo(W - 12, Y(v)); x.stroke(); x.fillStyle = C.txt; x.fillText(fmtShort(v), 4, Y(v) + 4); }
    items.forEach((it, i) => {
      const y0 = Y(0), y1 = Y(it.v), col = it.col || (it.v >= 0 ? C.good : C.bad);
      x.globalAlpha = hover == null || hover === i ? 1 : 0.45;
      const g = x.createLinearGradient(0, Math.min(y0, y1), 0, Math.max(y0, y1)); g.addColorStop(0, it.v >= 0 ? col : col + '99'); g.addColorStop(1, it.v >= 0 ? col + '99' : col);
      x.fillStyle = g; rr(P + i * bw + bw * 0.18, Math.min(y0, y1), bw * 0.64, Math.max(2, Math.abs(y1 - y0)), 4); x.globalAlpha = 1;
      if (items.length <= 16 || i % Math.ceil(items.length / 14) === 0) { x.fillStyle = C.txt; const l = String(it.l); x.fillText(l, P + i * bw + bw / 2 - x.measureText(l).width / 2, H - 6); }
    });
  };
  draw();
  c.onmousemove = e => { const r = c.getBoundingClientRect(), i = Math.floor((e.clientX - r.left - P) / bw); if (i < 0 || i >= items.length) { draw(); return tip(e); } draw(i); tip(e, `<b class="${cls(items[i].v)}">${items[i].fmt ? items[i].fmt(items[i].v) : money(items[i].v)}</b> <span class="note">${esc(items[i].tip || items[i].l)}</span>`); };
  c.onmouseleave = e => { draw(); tip(e); };
}
function fmtShort(v) { const a = Math.abs(v); return (v < 0 ? '-' : '') + (a >= 1e6 ? (a / 1e6).toFixed(1) + 'M' : a >= 1e4 ? (a / 1e3).toFixed(1) + 'k' : Math.round(a).toLocaleString()); }
function sparkSVG(vals, col) {
  if (vals.length < 2) return ''; const lo = Math.min(...vals), hi = Math.max(...vals), sp = hi - lo || 1;
  const pts = vals.map((v, i) => `${(i / (vals.length - 1) * 100).toFixed(2)},${(40 - (v - lo) / sp * 34 + 3).toFixed(2)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 100 46" preserveAspectRatio="none"><defs><linearGradient id="sg${col.slice(1)}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".35"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs><polygon points="0,46 ${pts} 100,46" fill="url(#sg${col.slice(1)})"/><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;
}
function ringSVG(frac, col, size = 54) {
  const r = size / 2 - 5, c = 2 * Math.PI * r;
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="#222a3d" stroke-width="6"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${col}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${c * Math.max(0, Math.min(1, frac))} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
}

/* ---------- views ---------- */
function kpi(label, val, c = '', sub = '', extra = '', klass = '') { return `<div class="card kpi ${klass}"><div class="l">${label}</div><div class="v ${c}">${val}</div><div class="s">${sub}</div>${extra}</div>`; }
function renderDashboard() {
  if (!S.trades.length) {
    $('#view-dashboard').innerHTML = `<div class="card empty-state"><div class="logo">EL</div><h2>Welcome to Edge Ledger</h2>
      <p class="note">Import your trades from ATAS or your broker, or add one by hand. Everything stays on this computer.</p>
      <div class="toolbar"><button id="esImport">Import CSV</button><button class="ghost" id="esNew">Add a trade</button><button class="ghost" id="esDemo">Explore with demo data</button></div></div>`;
    $('#esImport').onclick = openImport; $('#esNew').onclick = () => openTrade(null); $('#esDemo').onclick = loadDemo; return;
  }
  const list = filtered(), s = stats(list), sess = evalSession(S.trades.filter(t => sessionDay(t) === currentSessionDay()));
  const pf = s.pf === Infinity ? '∞' : s.pf.toFixed(2);
  const sorted = [...list].sort((a, b) => tradeTs(a).localeCompare(tradeTs(b)));
  let eq = 0; const eqVals = [0, ...sorted.map(t => eq += netPnl(t))];
  const byDay = {}; sorted.forEach(t => byDay[t.date] = (byDay[t.date] || 0) + netPnl(t));
  const winCol = s.winRate >= .5 ? C.good : s.winRate >= .4 ? '#f5b546' : C.bad;
  $('#view-dashboard').innerHTML = `
  <div class="grid kpis">
    ${kpi('Net P&L', money(s.net), cls(s.net), `${s.n} trades · ${s.tradingDays} days`, sparkSVG(eqVals, s.net >= 0 ? C.good : C.bad), 'hero')}
    ${kpi('Win rate', (s.winRate * 100).toFixed(1) + '%', '', `${s.wins}W · ${s.losses}L`, ringSVG(s.winRate, winCol))}
    ${kpi('Profit factor', pf, s.pf >= 1 ? 'pos' : 'neg', 'Gross win ÷ gross loss', ringSVG(Math.min(1, (s.pf === Infinity ? 3 : s.pf) / 3), s.pf >= 1 ? C.good : C.bad))}
    ${kpi('Expectancy', money(s.expectancy), cls(s.expectancy), 'Average net per trade')}
    ${kpi('Day win rate', s.tradingDays ? (s.greenDays / s.tradingDays * 100).toFixed(0) + '%' : '–', '', `${s.greenDays} green of ${s.tradingDays} days`, ringSVG(s.tradingDays ? s.greenDays / s.tradingDays : 0, C.acc2))}
  </div>
  <div class="grid kpis mt">
    ${kpi('Avg win', money(s.avgWin, false), 'pos', `Best ${money(s.best)}`)}
    ${kpi('Avg loss', money(s.avgLoss), 'neg', `Worst ${money(s.worst)}`)}
    ${kpi('Win / loss ratio', s.avgLoss ? (s.avgWin / -s.avgLoss).toFixed(2) : '–', '', 'Avg win ÷ avg loss')}
    ${kpi('Max drawdown', money(-s.mdd), s.mdd ? 'neg' : '', 'Peak to trough, closed trades')}
    ${kpi('Avg R', s.avgR == null ? '–' : s.avgR.toFixed(2) + 'R', cls(s.avgR), 'Trades with a stop set')}
  </div>
  <div class="grid two mt">
    <div class="card"><h3>Cumulative P&L<span class="hint">${sorted[0]?.date || ''} → ${sorted[sorted.length - 1]?.date || ''}</span></h3><canvas class="chart" id="cEquity"></canvas></div>
    <div class="card"><h3>Risk Guard · today<span class="hint">Session ${currentSessionDay()}</span></h3>
      <div class="status-big"><span class="badge ${sess.cls}">${sess.status}</span><span class="pnlbig ${cls(sess.pnl)}">${money(sess.pnl)}</span></div>
      ${riskMeters(sess)}
      <div class="note">${sess.reasons.map(esc).join('<br>') || 'All limits clear. Trade your plan.'}</div>
    </div>
  </div>
  <div class="grid two mt">
    <div class="card"><h3>Daily net P&L<span class="hint">Last 40 trading days</span></h3><canvas class="chart" id="cDaily"></canvas></div>
    <div class="card"><h3>Discipline</h3>
      ${(() => { const f = stats(list.filter(t => t.rulesFollowed !== false)), b = stats(list.filter(t => t.rulesFollowed === false));
        return `<div class="statgrid">
          <div class="stat"><div class="l">Rules followed · ${f.n}</div><div class="v ${cls(f.net)}">${money(f.net)}</div><div class="note">${(f.winRate * 100).toFixed(0)}% win · ${money(f.expectancy)}/trade</div></div>
          <div class="stat"><div class="l">Rules broken · ${b.n}</div><div class="v ${cls(b.net)}">${money(b.net)}</div><div class="note">${(b.winRate * 100).toFixed(0)}% win · ${money(b.expectancy)}/trade</div></div>
          <div class="stat"><div class="l">Fees paid</div><div class="v">${money(s.fees, false)}</div></div>
          <div class="stat"><div class="l">Best day share</div><div class="v">${s.consistency != null ? (s.consistency * 100).toFixed(0) + '%' : '–'}</div><div class="note">of total profit</div></div>
        </div>`; })()}
    </div>
  </div>`;
  $('#view-dashboard').insertAdjacentHTML('beforeend', dashExtras(list));
  lineChart($('#cEquity'), [{ y: 0, label: sorted[0]?.date || '' }, ...sorted.map((t, i) => ({ y: eqVals[i + 1], label: t.date, sub: `${t.instrument} ${money(netPnl(t))}` }))]);
  barChart($('#cDaily'), Object.entries(byDay).slice(-40).map(([d, v]) => ({ l: d.slice(5), v, tip: d })));
  dashExtrasCharts(list);
}
function meter(label, val, max, bad) {
  const pct = max > 0 ? Math.min(100, Math.max(0, val / max * 100)) : 0;
  const col = !bad ? 'linear-gradient(90deg,#1fa57a,var(--good))' : pct >= 100 ? 'var(--bad)' : pct >= 75 ? 'var(--warn)' : 'linear-gradient(90deg,var(--accent),var(--accent2))';
  const [a, b] = String(label).split('|');
  return `<div class="mrow"><span>${a}</span><b>${b ?? ''}</b></div><div class="meter"><div style="width:${pct}%;background:${col}"></div></div>`;
}
function riskMeters(sess) {
  const r = S.risk; return `
  ${r.lossLimit > 0 ? meter(`Daily loss limit|${money(Math.min(0, sess.pnl), false)} / $${r.lossLimit}`, -Math.min(0, sess.pnl), r.lossLimit, true) : ''}
  ${r.profitTarget > 0 ? meter(`Profit target|${money(Math.max(0, sess.pnl), false)} / $${r.profitTarget}`, Math.max(0, sess.pnl), r.profitTarget) : ''}
  ${r.maxTradesPerDay > 0 ? meter(`Trades|${sess.count} / ${r.maxTradesPerDay}`, sess.count, r.maxTradesPerDay, true) : ''}
  ${r.consecutiveLossesLimit > 0 ? meter(`Loss streak|${sess.streak} / ${r.consecutiveLossesLimit}`, sess.streak, r.consecutiveLossesLimit, true) : ''}`;
}

function renderTrades() {
  const list = filtered(), { m } = breachMap(), k = S.sort.key, d = S.sort.dir;
  const val = t => k === 'pnl' ? netPnl(t) : k === 'r' ? (rMultiple(t) ?? -1e9) : k === 'ts' ? tradeTs(t) : String(t[k] ?? '');
  list.sort((a, b) => { const A = val(a), B = val(b); return (A > B ? 1 : A < B ? -1 : 0) * d; });
  const shotCount = id => S.shots.filter(s => s.tradeId === id).length; const openFlag = t => t.open ? 'Open position' : '';
  const cols = [['ts', 'Date/time'], ['instrument', 'Instrument'], ['side', 'Side'], ['qty', 'Qty', 1], ['entry', 'Entry', 1], ['exit', 'Exit', 1], ['pnl', 'Net P&L', 1], ['r', 'R', 1], ['setup', 'Setup'], ['tags', 'Tags'], ['shots', '📷'], ['flags', 'Risk flags']];
  $('#view-trades').innerHTML = `
  <div class="card" style="padding:6px 6px 0"><div class="tablewrap"><table><thead><tr>${cols.map(([key, l, n]) => `<th data-k="${key}" class="${n ? 'num' : ''}">${l}${S.sort.key === key ? (d > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>
  <tbody>${list.map(t => { const p = netPnl(t), r = rMultiple(t), fl = m.get(t.id) || []; return `<tr data-id="${t.id}">
    <td>${esc(t.date)} <span class="note">${esc(t.time || '')}</span></td><td class="sym">${esc(t.instrument)}</td><td><span class="side ${esc(t.side)}">${esc(t.side)}</span></td><td class="num">${t.qty ?? ''}</td>
    <td class="num">${t.entry ?? ''}</td><td class="num">${t.exit ?? ''}</td><td class="num"><span class="pnl ${cls(p)}">${money(p)}</span></td><td class="num ${cls(r)}">${r == null ? '' : r.toFixed(2)}</td>
    <td>${esc(t.setup || '')}</td><td>${(t.tags || []).map(x => `<span class="pill">${esc(x)}</span>`).join('')}</td><td>${shotCount(t.id) ? `<span class="cam">◉ ${shotCount(t.id)}</span>` : ''}</td>
    <td class="flag">${t.open ? '<span class="pill">Open</span>' : ''}${fl.map(esc).join('; ')}${t.rulesFollowed === false ? (fl.length ? '; ' : '') + 'Rules broken' : ''}</td></tr>`; }).join('') || `<tr><td colspan="12" class="note" style="padding:30px;text-align:center">No trades match. Add one or import a CSV.</td></tr>`}</tbody></table></div></div>`;
  $('#pageSub').textContent = `${list.length} trades · net ${money(stats(list).net)}`;
  $$('#view-trades th').forEach(th => th.onclick = () => { const kk = th.dataset.k; if (['tags', 'shots', 'flags'].includes(kk)) return; S.sort = { key: kk, dir: S.sort.key === kk ? -S.sort.dir : -1 }; renderTrades(); });
  $$('#view-trades tbody tr[data-id]').forEach(tr => tr.onclick = () => openTrade(tr.dataset.id));
}

function groupTable(title, rows, sortFn = (a, b) => b.net - a.net) {
  return `<div class="card"><h3>${title}</h3><table><tr><th></th><th class="num">Trades</th><th class="num">Win%</th><th class="num">PF</th><th class="num">Avg</th><th class="num">Net</th></tr>
  ${rows.sort(sortFn).map(r => `<tr><td class="sym">${esc(r.k)}</td><td class="num">${r.n}</td><td class="num"><div class="bar-cell">${(r.winRate * 100).toFixed(0)}%<div class="minibar"><i style="width:${r.winRate * 100}%;background:var(--good)"></i><i style="width:${100 - r.winRate * 100}%;background:var(--bad);opacity:.6"></i></div></div></td><td class="num">${r.pf === Infinity ? '∞' : r.pf.toFixed(2)}</td><td class="num ${cls(r.expectancy)}">${money(r.expectancy)}</td><td class="num"><span class="pnl ${cls(r.net)}">${money(r.net)}</span></td></tr>`).join('') || '<tr><td class="note" colspan="6">No data</td></tr>'}</table></div>`;
}
function renderReports() {
  const list = filtered(), DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const byName = (a, b) => a.k.localeCompare(b.k, undefined, { numeric: true });
  const sorted = [...list].sort((a, b) => netPnl(b) - netPnl(a));
  const tradeRow = t => `<tr data-id="${t.id}"><td>${t.date}</td><td class="sym">${esc(t.instrument)}</td><td><span class="side ${esc(t.side)}">${esc(t.side)}</span></td><td>${esc(t.setup || '')}</td><td class="num"><span class="pnl ${cls(netPnl(t))}">${money(netPnl(t))}</span></td></tr>`;
  $('#view-reports').innerHTML = `
  <div class="grid half">${groupTable('By setup', groupBy(list, t => t.setup || '—'))}${groupTable('By instrument', groupBy(list, t => rootSymbol(t.instrument)))}</div>
  <div class="grid half mt">${groupTable('By weekday', groupBy(list, t => DOW[new Date(t.date + 'T12:00').getDay()]), (a, b) => DOW.indexOf(a.k) - DOW.indexOf(b.k))}
    ${groupTable('By hour of entry', groupBy(list, t => (t.time || '00').slice(0, 2) + ':00'), byName)}</div>
  <div class="grid half mt">${groupTable('By tag', groupBy(list, t => (t.tags && t.tags.length) ? t.tags : '—'))}${groupTable('By market regime', groupBy(list, t => t.regime || '—'))}</div>
  <div class="grid half mt">${groupTable('By side', groupBy(list, t => t.side))}
    <div class="card"><h3>P&L distribution</h3><canvas class="chart" id="cDist"></canvas></div></div>
  <div class="grid half mt">
    <div class="card"><h3>Best trades</h3><table>${sorted.slice(0, 5).map(tradeRow).join('')}</table></div>
    <div class="card"><h3>Worst trades</h3><table>${sorted.slice(-5).reverse().map(tradeRow).join('')}</table></div></div>`;
  const pn = list.map(netPnl);
  if (pn.length) {
    const lo = Math.min(...pn), hi = Math.max(...pn), bins = Math.min(20, Math.max(5, Math.ceil(Math.sqrt(pn.length)))), w = (hi - lo) / bins || 1;
    const counts = Array.from({ length: bins }, (_, i) => ({ l: Math.round(lo + w * (i + .5)), v: 0 }));
    pn.forEach(p => counts[Math.min(bins - 1, Math.floor((p - lo) / w))].v++);
    const [x, W, H] = setupCanvas($('#cDist')), max = Math.max(...counts.map(c => c.v)), bw = (W - 20) / bins;
    x.font = '10px system-ui';
    counts.forEach((c, i) => { const h = (H - 30) * c.v / max; x.fillStyle = c.l >= 0 ? C.good : C.bad; x.beginPath(); x.roundRect ? x.roundRect(10 + i * bw + 2, H - 20 - h, bw - 4, h, 4) : x.rect(10 + i * bw + 2, H - 20 - h, bw - 4, h); x.fill();
      if (i % Math.ceil(bins / 6) === 0) { x.fillStyle = '#8b93a7'; x.fillText(c.l.toLocaleString(), 10 + i * bw, H - 6); } });
  } else barChart($('#cDist'), []);
  $$('#view-reports tr[data-id]').forEach(tr => tr.onclick = () => openTrade(tr.dataset.id));
}

/* ---------- risk guard ---------- */
function riskLocked() {
  const today = evalSession(S.trades.filter(t => sessionDay(t) === currentSessionDay()));
  const blocked = today.status === 'Blocked' || today.status === 'Target';
  if (!blocked || S.risk.changeMode === 'AnyTime') return { locked: false, today };
  if (S.risk.changeMode === 'Disabled When Blocked') return { locked: true, hard: true, today };
  return { locked: !S.riskUnlocked, today };
}
function renderRisk() {
  const r = S.risk, { locked, hard, today } = riskLocked(), { days } = breachMap();
  const f = (key, label, type = 'number', extra = '') => `<label>${label}<input data-r="${key}" type="${type}" value="${esc(r[key])}" ${extra}></label>`;
  const sel = (key, label, opts) => `<label>${label}<select data-r="${key}">${opts.map(o => `<option ${r[key] === o ? 'selected' : ''}>${o}</option>`).join('')}</select></label>`;
  const chk = (key, label) => `<label class="check"><input type="checkbox" data-r="${key}" ${r[key] ? 'checked' : ''}> ${label}</label>`;
  $('#view-risk').innerHTML = `
  <div class="grid two">
    <div class="card"><h3>Risk Guard settings · ${esc(r.accountName)}</h3>
      ${locked ? `<div class="lockbar">🔒 Settings are locked because today's session is <b>${today.status}</b> (change mode: ${esc(r.changeMode)}).
        ${hard ? ' They unlock after the reset time.' : ' <input type="password" id="pp" placeholder="Passphrase"> <button id="ppGo">Unlock</button>'}</div>` : ''}
      <fieldset id="riskForm" ${locked ? 'disabled' : ''} style="border:0;padding:0;margin:0">
      <div class="form">
        ${f('accountName', 'Account', 'text')}${chk('enabled', 'Risk Guard on')}<span></span>
        ${f('lossLimit', 'Daily loss limit ($)', 'number', 'min="0" step="any"')}${f('profitTarget', 'Daily profit target ($)', 'number', 'min="0" step="any"')}
        ${f('maxTradesPerDay', 'Max trades per day', 'number', 'min="0"')}${f('maxContracts', 'Max contracts per trade (0 = off)', 'number', 'min="0"')}
        ${f('consecutiveLossesLimit', 'Consecutive losses limit', 'number', 'min="0"')}${f('lossThreshold', 'Loss threshold per trade ($)', 'number', 'min="0" step="any"')}
        ${f('resetTime', `Reset time (CT) · ${(() => { const m = resetLocalMin(); return pad(Math.floor(m / 60)) + ':' + pad(m % 60); })()} your time`, 'time')}${chk('includeCommissions', 'Include commissions')}
        ${sel('responseMode', 'Response mode', ['Notification Only', 'Reduce Only'])}${sel('changeMode', 'Settings change mode', ['AnyTime', 'Passphrase When Blocked', 'Disabled When Blocked'])}
        ${f('passphrase', 'Passphrase', 'password', 'autocomplete="new-password"')}<span></span>
      </div>
      </fieldset>
      <div class="toolbar" style="margin-top:14px"><button id="riskSave" ${locked ? 'disabled' : ''}>Save settings</button>
        <button class="ghost" id="riskExport">Export settings (JSON)</button><button class="ghost" id="riskCopy">Copy as checklist for ATAS</button></div>
      <p class="note">These are the same fields as the ATAS Risk Management window. Edge Ledger enforces them on your journal (status, flags, locks). ATAS does not publish a way for outside apps to write its Risk Management settings, so copy the values into ATAS with the checklist button. See README for the plan to sync them directly.</p>
    </div>
    <div class="card"><h3>Today · session ${currentSessionDay()}</h3>
      <div class="status-big"><span class="badge ${today.cls}">${today.status}${r.enabled && today.status === 'Blocked' ? ' · ' + esc(r.responseMode) : ''}</span><span class="pnlbig ${cls(today.pnl)}">${money(today.pnl)}</span></div>
      ${riskMeters(today)}<div class="note">${today.reasons.map(esc).join('<br>') || 'All limits clear.'}</div>
      <p class="note" style="margin-top:14px">Prop account balance, drawdown and targets are on the <a href="#" id="goEval" style="color:var(--accent2)">Evaluations</a> page.</p>
    </div>
  </div>
  <div class="card mt"><h3>Session history</h3><div class="tablewrap"><table><tr><th>Session</th><th class="num">Trades</th><th class="num">P&L</th><th class="num">Max loss streak</th><th>Status</th><th>Breaches</th></tr>
    ${days.slice(0, 60).map(d => `<tr><td>${d.day}</td><td class="num">${d.count}</td><td class="num ${cls(d.pnl)}">${money(d.pnl)}</td><td class="num">${d.maxStreak}</td><td><span class="badge ${d.cls}">${d.status}</span></td><td class="flag">${[...new Set([...d.reasons, ...d.breaches.map(b => b.why)])].map(esc).join('; ')}</td></tr>`).join('') || '<tr><td class="note" colspan="6">No sessions yet</td></tr>'}</table></div></div>`;
  $('#goEval').onclick = e => { e.preventDefault(); show('evaluations'); };
  if ($('#ppGo')) $('#ppGo').onclick = () => { if ($('#pp').value === r.passphrase && r.passphrase) { S.riskUnlocked = true; renderRisk(); } else toast('Wrong passphrase'); };
  $('#riskSave').onclick = async () => {
    const nr = { ...S.risk };
    $$('[data-r]').forEach(el => { const k = el.dataset.r; nr[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (num(el.value) ?? 0) : el.value; });
    if (nr.changeMode === 'Passphrase When Blocked' && !nr.passphrase) return toast('Set a passphrase for that change mode');
    S.risk = nr; await dbPut('kv', nr, 'risk'); S.riskUnlocked = false; toast('Risk settings saved'); renderAll();
  };
  $('#riskExport').onclick = () => { const { passphrase, ...pub } = S.risk; download('risk-guard-settings.json', JSON.stringify(pub, null, 2), 'application/json'); };
  $('#riskCopy').onclick = () => {
    const txt = `ATAS Risk Management · ${r.accountName}\nLoss Limit: ${r.lossLimit}\nProfit Target: ${r.profitTarget}\nInclude commissions: ${r.includeCommissions ? 'Yes' : 'No'}\nMax Trades per Day: ${r.maxTradesPerDay}\nConsecutive Losses Limit: ${r.consecutiveLossesLimit}\nLoss Threshold: ${r.lossThreshold}\nReset Time (CT): ${r.resetTime}\nResponse Mode: ${r.responseMode}\nSettings Change Mode: ${r.changeMode}`;
    navigator.clipboard?.writeText(txt).then(() => toast('Copied'), () => prompt('Copy this:', txt));
  };
}
function updateBadge() {
  const s = evalSession(S.trades.filter(t => sessionDay(t) === currentSessionDay()));
  const b = $('#riskBadge'); b.className = 'badge ' + s.cls; b.textContent = `${s.status} · ${money(s.pnl)}`;
  $('#sideRiskBody').innerHTML = `<div style="margin-top:10px">${riskMeters(s)}</div>`;
}

/* ---------- settings ---------- */
function renderSettings() {
  const pv = S.settings.pointValues;
  $('#view-settings').innerHTML = `<div class="grid half">
  <div class="card"><h3>Point values ($ per 1.00 price move per contract)</h3>
    <table id="pvTable">${Object.entries(pv).map(([k, v]) => `<tr><td><input value="${esc(k)}" data-pk></td><td><input type="number" step="any" value="${v}" data-pv></td><td><button class="ghost" data-del>×</button></td></tr>`).join('')}</table>
    <div class="toolbar" style="margin-top:8px"><button class="ghost" id="pvAdd">+ Add symbol</button><button id="pvSave">Save</button></div></div>
  <div class="card"><h3>Lists</h3>
    <label class="note">Setups (one per line)<textarea id="setSetups">${esc(S.settings.setups.join('\n'))}</textarea></label>
    <label class="note">Market regimes (one per line)<textarea id="setRegimes">${esc(S.settings.regimes.join('\n'))}</textarea></label>
    <div class="toolbar"><button id="listSave">Save</button></div>
    <h3 style="margin-top:18px">Backup</h3>
    <p class="note">Everything is stored only on this computer. Export a backup regularly; it includes screenshots.</p>
    <div class="toolbar"><button id="bkExport">Export backup</button><button class="ghost" id="bkImport">Restore backup…</button><button class="ghost" id="demo">Load demo data</button><button class="danger" id="wipe">Delete all data</button></div>
  </div></div>`;
  $('#pvAdd').onclick = () => { $('#pvTable').insertAdjacentHTML('beforeend', `<tr><td><input data-pk></td><td><input type="number" step="any" data-pv></td><td><button class="ghost" data-del>×</button></td></tr>`); bindDel(); };
  const bindDel = () => $$('#pvTable [data-del]').forEach(b => b.onclick = () => b.closest('tr').remove()); bindDel();
  $('#pvSave').onclick = async () => { const o = {}; $$('#pvTable tr').forEach(tr => { const k = $('[data-pk]', tr).value.trim().toUpperCase(), v = num($('[data-pv]', tr).value); if (k && v) o[k] = v; }); S.settings.pointValues = o; await saveSettings(); toast('Saved'); renderAll(); };
  $('#listSave').onclick = async () => { S.settings.setups = $('#setSetups').value.split('\n').map(s => s.trim()).filter(Boolean); S.settings.regimes = $('#setRegimes').value.split('\n').map(s => s.trim()).filter(Boolean); await saveSettings(); toast('Saved'); };
  $('#bkExport').onclick = exportBackup; $('#bkImport').onclick = importBackup;
  $('#demo').onclick = async () => { await loadDemo(); toast('Demo data loaded'); };
  $('#wipe').onclick = async () => { if (!confirm('Delete every trade, screenshot and setting in this browser?')) return; await Promise.all(['trades', 'shots', 'kv'].map(dbClear)); location.reload(); };
}
const saveSettings = () => dbPut('kv', S.settings, 'settings');

/* ---------- trade editor ---------- */
function openModal(html) { $('#modalBox').innerHTML = html; $('#modal').classList.remove('hidden'); }
function closeModal() { $('#modal').classList.add('hidden'); $('#modalBox').innerHTML = ''; document.onpaste = null; window._tradeAddFiles = null; }
$('#modal').addEventListener('mousedown', e => { if (e.target.id === 'modal') closeModal(); });

function openTrade(id) {
  const t = id ? { ...S.trades.find(x => x.id === id) } : { id: uid(), date: isoDate(new Date()), time: new Date().toTimeString().slice(0, 5), side: 'Long', qty: 1, fees: 0, tags: [], rulesFollowed: true, _new: true };
  const pending = []; // screenshots added before saving a new trade
  const fv = (k, l, type = 'text', extra = '') => `<label class="${extra}">${l}<input name="${k}" type="${type}" ${type === 'number' ? 'step="any"' : ''} value="${esc(t[k] ?? '')}"></label>`;
  openModal(`<div class="toolbar"><h2 style="margin:0">${t._new ? 'New trade' : esc(t.instrument) + ' · ' + esc(t.date)}</h2><span class="spacer"></span><span id="livePnl" class="livepnl"></span></div>
  <form id="tf" class="form">
    ${fv('date', 'Date', 'date')}${fv('time', 'Entry time', 'time')}${fv('instrument', 'Instrument (e.g. MNQZ6)')}
    <label>Side<select name="side"><option ${t.side === 'Long' ? 'selected' : ''}>Long</option><option ${t.side === 'Short' ? 'selected' : ''}>Short</option></select></label>
    ${fv('qty', 'Contracts', 'number')}${fv('entry', 'Entry price', 'number')}${fv('exit', 'Exit price', 'number')}${fv('stop', 'Initial stop', 'number')}
    ${fv('fees', 'Commissions & fees ($)', 'number')}${fv('pnlOverride', 'Net P&L override ($, optional)', 'number')}${fv('exitTime', 'Exit time', 'time')}${fv('pointValue', 'Point value (blank = auto)', 'number')}
    <label>Account<input name="account" list="dlAccounts" value="${esc(t.account || '')}"></label>
    ${fv('mfe', 'MFE (ticks, optional)', 'number')}${fv('mae', 'MAE (ticks, optional)', 'number')}${fv('postExit', 'Post-exit favourable move (ticks)', 'number')}
    <label>Setup<input name="setup" list="dlSetups" value="${esc(t.setup || '')}"></label>
    <label>Market regime<input name="regime" list="dlRegimes" value="${esc(t.regime || '')}"></label>
    <label class="wide">Tags (comma separated)<input name="tags" value="${esc((t.tags || []).join(', '))}"></label>
    <label class="check full"><input type="checkbox" name="rulesFollowed" ${t.rulesFollowed !== false ? 'checked' : ''}> I followed my trading rules on this trade</label>
    <label class="full">Notes / review<textarea name="notes">${esc(t.notes || '')}</textarea></label>
  </form>
  <datalist id="dlSetups">${S.settings.setups.map(s => `<option>${esc(s)}</option>`).join('')}</datalist>
  <datalist id="dlAccounts">${[...new Set([...(S.accounts || []).map(a => a.name), ...S.trades.map(x => x.account)])].filter(Boolean).map(s => `<option>${esc(s)}</option>`).join('')}</datalist>
  <datalist id="dlRegimes">${S.settings.regimes.map(s => `<option>${esc(s)}</option>`).join('')}</datalist>
  <div class="section-h">Chart screenshots</div>
  <div class="drop" id="drop"><b>Paste</b> a screenshot with Ctrl+V, <b>drop</b> image files here, or <button class="ghost" id="pick" type="button">Choose files</button><input type="file" id="file" accept="image/*" multiple hidden></div>
  <div class="thumbs" id="thumbs"></div>
  <div class="toolbar" style="margin-top:20px">${t._new ? '' : '<button class="danger" id="del">Delete trade</button>'}<span class="spacer"></span><button class="ghost" id="cancel">Cancel</button><button id="save">Save trade</button></div>`);
  const form = $('#tf');
  const read = () => {
    const fd = new FormData(form), o = { ...t };
    ['date', 'time', 'exitTime', 'instrument', 'side', 'setup', 'regime', 'notes', 'account'].forEach(k => o[k] = (fd.get(k) || '').trim());
    ['qty', 'entry', 'exit', 'stop', 'fees', 'pointValue', 'mfe', 'mae', 'postExit'].forEach(k => o[k] = num(fd.get(k)));
    o.pnlOverride = num(fd.get('pnlOverride')); o.fees = o.fees || 0;
    o.tags = String(fd.get('tags') || '').split(',').map(s => s.trim()).filter(Boolean); o.rulesFollowed = !!fd.get('rulesFollowed');
    return o;
  };
  const live = () => { const o = read(), p = netPnl(o), r = rMultiple(o); $('#livePnl').innerHTML = `<span class="${cls(p)}">${money(p)}</span>${r != null ? ` <span class="note">${r.toFixed(2)}R</span>` : ''}`; };
  form.oninput = live; live();
  const thumbs = () => {
    const list = [...S.shots.filter(s => s.tradeId === t.id), ...pending];
    $('#thumbs').innerHTML = list.map(s => `<div class="thumb" data-s="${s.id}"><img src="${shotURL(s)}"><div class="cap">${esc(s.caption || (s.shapes?.length ? `${s.shapes.length} annotations` : 'Click to view / annotate'))}</div><button class="x danger" data-x="${s.id}" type="button">×</button></div>`).join('');
    $$('#thumbs .thumb').forEach(el => el.onclick = e => { if (e.target.dataset.x) return; const s = list.find(x => x.id === el.dataset.s); openViewer(s, list, async () => { if (!pending.includes(s)) await dbPut('shots', s); thumbs(); }); });
    $$('#thumbs [data-x]').forEach(b => b.onclick = async () => { const sid = b.dataset.x, pi = pending.findIndex(p => p.id === sid); if (pi >= 0) pending.splice(pi, 1); else { if (!confirm('Delete this screenshot?')) return; await dbDel('shots', sid); S.shots = S.shots.filter(s => s.id !== sid); } thumbs(); });
  };
  const addFiles = async files => {
    for (const f of files) { if (!f.type.startsWith('image/')) continue; const s = { id: uid(), tradeId: t.id, blob: f, name: f.name, shapes: [], caption: f.caption || '', createdAt: Date.now() };
      if (t._new) pending.push(s); else { await dbPut('shots', s); S.shots.push(s); } }
    thumbs(); toast('Screenshot added');
  };
  thumbs(); window._tradeAddFiles = addFiles;
  const drop = $('#drop');
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); }; drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); };
  $('#pick').onclick = () => $('#file').click(); $('#file').onchange = e => addFiles(e.target.files);
  document.onpaste = e => { const files = [...(e.clipboardData?.items || [])].filter(i => i.type.startsWith('image/')).map(i => i.getAsFile()); if (files.length) { e.preventDefault(); addFiles(files); } };
  $('#cancel').onclick = closeModal;
  $('#save').onclick = async () => {
    const o = read(); if (!o.date || !o.instrument) return toast('Date and instrument are required');
    delete o._new; await dbPut('trades', o);
    const i = S.trades.findIndex(x => x.id === o.id); if (i >= 0) S.trades[i] = o; else S.trades.push(o);
    for (const s of pending) { await dbPut('shots', s); S.shots.push(s); }
    const sess = evalSession(S.trades.filter(x => sessionDay(x) === sessionDay(o)));
    closeModal(); renderAll();
    if (S.risk.enabled && sess.status === 'Blocked') toast(`Risk Guard: ${sess.reasons[0]} (${S.risk.responseMode})`); else toast('Trade saved');
  };
  if ($('#del')) $('#del').onclick = async () => {
    if (!confirm('Delete this trade and its screenshots?')) return;
    await dbDel('trades', t.id); for (const s of S.shots.filter(s => s.tradeId === t.id)) await dbDel('shots', s.id);
    S.trades = S.trades.filter(x => x.id !== t.id); S.shots = S.shots.filter(s => s.tradeId !== t.id); closeModal(); renderAll();
  };
}
const urlCache = new WeakMap();
function shotURL(s) { if (!urlCache.has(s.blob)) urlCache.set(s.blob, URL.createObjectURL(s.blob)); return urlCache.get(s.blob); }

/* ---------- screenshot viewer + annotator ---------- */
function openViewer(shot, list, onSave) {
  const V = $('#viewer'); V.classList.remove('hidden');
  let idx = list.indexOf(shot), tool = 'arrow', color = '#ffd400', width = 4, shapes, img, drawing = null, dirty = false;
  V.innerHTML = `<div class="vt">
    <button class="ghost" id="vClose">✕ Close</button><button class="ghost" id="vPrev">‹</button><span id="vPos" class="note"></span><button class="ghost" id="vNext">›</button>
    <span style="width:10px"></span><div class="grp">${[['arrow', '↗ Arrow'], ['line', '╱ Line'], ['hline', '┄ Level'], ['rect', '▢ Box'], ['pen', '✎ Pen'], ['text', 'T Text']].map(([k, l]) => `<button class="tool" data-t="${k}">${l}</button>`).join('')}</div>
    <input type="color" id="vColor" value="${color}"><select id="vWidth">${[2, 4, 6, 10].map(w => `<option ${w === width ? 'selected' : ''}>${w}</option>`).join('')}</select>
    <button class="ghost" id="vUndo">Undo</button><button class="ghost" id="vClear">Clear</button>
    <input id="vCap" placeholder="Caption" style="width:220px">
    <span style="flex:1"></span><button class="ghost" id="vDl">Download PNG</button><button id="vSave">Save annotations</button></div>
    <div class="stage"><canvas id="vC"></canvas></div>`;
  const c = $('#vC'), x = c.getContext('2d');
  const load = () => {
    const s = list[idx]; shapes = JSON.parse(JSON.stringify(s.shapes || [])); dirty = false; $('#vCap').value = s.caption || '';
    $('#vPos').textContent = `${idx + 1} / ${list.length}`;
    img = new Image(); img.onload = () => { c.width = img.naturalWidth; c.height = img.naturalHeight; draw(); }; img.src = shotURL(s);
  };
  const draw = () => { x.clearRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0); [...shapes, drawing].filter(Boolean).forEach(s => paint(x, s, c.width)); };
  const pos = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
  const scale = () => c.width / c.getBoundingClientRect().width;
  c.onpointerdown = e => {
    const [px, py] = pos(e);
    if (tool === 'text') { const txt = prompt('Text'); if (txt) { shapes.push({ t: 'text', c: color, w: width * scale(), p: [px, py], txt }); dirty = true; draw(); } return; }
    c.setPointerCapture(e.pointerId); drawing = { t: tool, c: color, w: width * scale(), p: [px, py, px, py], pts: [[px, py]] };
  };
  c.onpointermove = e => { if (!drawing) return; const [px, py] = pos(e); drawing.p[2] = px; drawing.p[3] = py; if (drawing.t === 'pen') drawing.pts.push([px, py]); draw(); };
  c.onpointerup = () => { if (!drawing) return; if (drawing.t !== 'pen') delete drawing.pts; shapes.push(drawing); drawing = null; dirty = true; draw(); };
  const setTool = k => { tool = k; $$('.vt .tool').forEach(b => b.classList.toggle('on', b.dataset.t === k)); };
  $$('.vt .tool').forEach(b => b.onclick = () => setTool(b.dataset.t)); setTool(tool);
  $('#vColor').oninput = e => color = e.target.value; $('#vWidth').onchange = e => width = +e.target.value;
  $('#vUndo').onclick = () => { shapes.pop(); dirty = true; draw(); }; $('#vClear').onclick = () => { shapes = []; dirty = true; draw(); };
  $('#vCap').oninput = () => dirty = true;
  const save = async () => { const s = list[idx]; s.shapes = shapes; s.caption = $('#vCap').value; await onSave(); dirty = false; toast('Annotations saved'); };
  $('#vSave').onclick = save;
  $('#vDl').onclick = () => c.toBlob(b => download((list[idx].caption || 'screenshot') + '.png', b));
  const go = async n => { if (dirty && confirm('Save annotations first?')) await save(); idx = (idx + n + list.length) % list.length; load(); };
  $('#vPrev').onclick = () => go(-1); $('#vNext').onclick = () => go(1);
  const close = async () => { if (dirty && confirm('Save annotations before closing?')) await save(); V.classList.add('hidden'); V.innerHTML = ''; document.removeEventListener('keydown', keys); };
  $('#vClose').onclick = close;
  const keys = e => { if (e.target.tagName === 'INPUT') return; if (e.key === 'Escape') close(); if (e.key === 'ArrowLeft') go(-1); if (e.key === 'ArrowRight') go(1); if ((e.ctrlKey || e.metaKey) && e.key === 'z') { shapes.pop(); draw(); } };
  document.addEventListener('keydown', keys);
  load();
}
function paint(x, s, W) {
  x.save(); x.strokeStyle = x.fillStyle = s.c; x.lineWidth = s.w; x.lineCap = x.lineJoin = 'round';
  const [a, b, c2, d] = s.p;
  if (s.t === 'line' || s.t === 'arrow') { x.beginPath(); x.moveTo(a, b); x.lineTo(c2, d); x.stroke();
    if (s.t === 'arrow') { const ang = Math.atan2(d - b, c2 - a), h = s.w * 4; x.beginPath(); x.moveTo(c2, d); x.lineTo(c2 - h * Math.cos(ang - .45), d - h * Math.sin(ang - .45)); x.lineTo(c2 - h * Math.cos(ang + .45), d - h * Math.sin(ang + .45)); x.closePath(); x.fill(); } }
  else if (s.t === 'hline') { x.setLineDash([s.w * 3, s.w * 2]); x.beginPath(); x.moveTo(0, b); x.lineTo(W, b); x.stroke(); }
  else if (s.t === 'rect') { x.strokeRect(a, b, c2 - a, d - b); x.globalAlpha = .12; x.fillRect(a, b, c2 - a, d - b); }
  else if (s.t === 'pen') { x.beginPath(); (s.pts || []).forEach(([px, py], i) => i ? x.lineTo(px, py) : x.moveTo(px, py)); x.stroke(); }
  else if (s.t === 'text') { x.font = `bold ${Math.max(14, s.w * 5)}px system-ui`; x.lineWidth = Math.max(2, s.w / 1.5); x.strokeStyle = 'rgba(0,0,0,.8)'; x.strokeText(s.txt, a, b); x.fillText(s.txt, a, b); }
  x.restore();
}

/* ---------- CSV import ---------- */
function parseCSV(text) {
  const delim = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : text.split('\n')[0].includes('\t') ? '\t' : ',';
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true; else if (ch === delim) { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.some(v => v.trim())) rows.push(row); row = []; }
    else f += ch;
  }
  row.push(f); if (row.some(v => v.trim())) rows.push(row);
  return rows;
}
const IMPORT_FIELDS = [
  ['datetime', 'Entry date/time', ['open time', 'entry time', 'opened', 'open date', 'entry date', 'datetime', 'time', 'date/time', 'buy time']],
  ['date', 'Entry date (if separate)', ['date', 'trade date']],
  ['exitTime', 'Exit date/time', ['close time', 'exit time', 'closed', 'sell time']],
  ['instrument', 'Instrument', ['instrument', 'symbol', 'security', 'contract', 'ticker']],
  ['side', 'Side / direction', ['side', 'direction', 'type', 'action', 'b/s', 'position']],
  ['qty', 'Contracts', ['open volume', 'volume', 'qty', 'quantity', 'size', 'contracts', 'amount']],
  ['entry', 'Entry price', ['open price', 'entry price', 'entry', 'avg entry', 'buy price', 'price in']],
  ['exit', 'Exit price', ['close price', 'exit price', 'exit', 'avg exit', 'sell price', 'price out']],
  ['pnl', 'P&L ($)', ['pnl', 'p&l', 'profit', 'net pnl', 'net p&l', 'realized pnl', 'profit/loss', 'result']],
  ['fees', 'Commission / fees', ['commission', 'commissions', 'fees', 'fee']],
  ['account', 'Account', ['account']]
];
function openImport() {
  openModal(`<h2 style="margin-top:0">Import trades from CSV</h2>
  <p class="note">Works with ATAS journal/statistics exports and most broker or platform trade exports (one row per closed trade). Choose a file, check the column mapping, then import.</p>
  <input type="file" id="csvFile" accept=".csv,.txt,.tsv"><div id="mapArea"></div>`);
  $('#csvFile').onchange = async e => {
    const rows = parseCSV(await e.target.files[0].text()); if (rows.length < 2) return toast('No rows found');
    const head = rows[0].map(h => h.trim()), lower = head.map(h => h.toLowerCase());
    const guess = syn => { for (const s of syn) { const i = lower.indexOf(s); if (i >= 0) return i; } for (const s of syn) { const i = lower.findIndex(h => h.includes(s)); if (i >= 0) return i; } return -1; };
    const used = new Set(); const map = {};
    IMPORT_FIELDS.forEach(([k, , syn]) => { let i = guess(syn); if (used.has(i)) i = -1; if (i >= 0) used.add(i); map[k] = i; });
    $('#mapArea').innerHTML = `<div class="form" style="margin-top:12px">${IMPORT_FIELDS.map(([k, l]) => `<label>${l}<select data-m="${k}"><option value="-1">—</option>${head.map((h, i) => `<option value="${i}" ${map[k] === i ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select></label>`).join('')}</div>
      <p class="note">${rows.length - 1} rows. Preview of the first row: ${esc(rows[1].join(' | '))}</p>
      <label class="note"><input type="checkbox" id="skipDup" checked> Skip trades already in the journal (same time, instrument, qty, entry and exit)</label>
      <div class="toolbar" style="margin-top:12px"><span class="spacer"></span><button class="ghost" id="impCancel">Cancel</button><button id="impGo">Import</button></div>`;
    $('#impCancel').onclick = closeModal;
    $('#impGo').onclick = async () => {
      $$('[data-m]').forEach(s => map[s.dataset.m] = +s.value);
      const get = (r, k) => map[k] >= 0 ? (r[map[k]] ?? '').trim() : '';
      const keyOf = t => [t.date, t.time, rootSymbol(t.instrument), t.qty, t.entry, t.exit].join('|');
      const existing = new Set(S.trades.map(keyOf)); let added = 0, skipped = 0;
      for (const r of rows.slice(1)) {
        const dt = parseDateTime(get(r, 'datetime') || get(r, 'date')); if (!dt) { skipped++; continue; }
        let qty = num(get(r, 'qty')); const sideRaw = get(r, 'side').toLowerCase();
        let side = /sell|short|^s$|-1/.test(sideRaw) ? 'Short' : /buy|long|^b$|^1$/.test(sideRaw) ? 'Long' : null;
        if (!side && qty != null) side = qty < 0 ? 'Short' : 'Long';
        qty = qty == null ? 1 : Math.abs(qty);
        const entry = num(get(r, 'entry')), exit = num(get(r, 'exit')), pnl = num(get(r, 'pnl')), fees = Math.abs(num(get(r, 'fees')) || 0);
        if (!side && entry != null && exit != null && pnl != null) side = (exit - entry) * pnl >= 0 ? 'Long' : 'Short';
        const ex = parseDateTime(get(r, 'exitTime'));
        const t = { id: uid(), date: dt.date, time: dt.time, exitTime: ex?.time || '', instrument: get(r, 'instrument') || 'UNKNOWN', side: side || 'Long', qty, entry, exit, fees, stop: null,
          pnlOverride: (entry == null || exit == null) && pnl != null ? pnl : null, account: get(r, 'account'), tags: [], rulesFollowed: true, setup: '', regime: '', notes: '' };
        if ($('#skipDup').checked && existing.has(keyOf(t))) { skipped++; continue; }
        existing.add(keyOf(t)); await dbPut('trades', t); S.trades.push(t); added++;
      }
      closeModal(); renderAll(); toast(`Imported ${added} trades${skipped ? `, skipped ${skipped}` : ''}`);
    };
  };
}
function parseDateTime(s) {
  if (!s) return null; s = s.trim();
  let m = s.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (m) return { date: `${m[1]}-${pad(m[2])}-${pad(m[3])}`, time: m[4] ? `${pad(m[4])}:${m[5]}` : '' };
  m = s.match(/(\d{1,2})[-./](\d{1,2})[-./](\d{2,4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?)?/i);
  if (m) {
    let [, a, b, y, h, mi, ap] = m; y = y.length === 2 ? '20' + y : y;
    const dotted = s.includes('.'); const [dd, mm] = dotted || +a > 12 ? [a, b] : [b, a];
    if (h && ap) { h = +h % 12 + (ap.toUpperCase() === 'PM' ? 12 : 0); }
    return { date: `${y}-${pad(mm)}-${pad(dd)}`, time: h ? `${pad(h)}:${mi}` : '' };
  }
  const d = new Date(s); return isNaN(d) ? null : { date: isoDate(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/* ---------- backup ---------- */
function download(name, data, type) { const b = data instanceof Blob ? data : new Blob([data], { type }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
const blobToDataURL = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
async function exportBackup() {
  const shots = []; for (const s of S.shots) shots.push({ ...s, blob: await blobToDataURL(s.blob) });
  download(`edge-ledger-backup-${isoDate(new Date())}.json`, JSON.stringify({ app: 'edge-ledger', version: 1, trades: S.trades, shots, settings: S.settings, risk: S.risk, extra: await extraBackup() }), 'application/json');
}
function importBackup() {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json';
  inp.onchange = async () => {
    try {
      const d = JSON.parse(await inp.files[0].text()); if (d.app !== 'edge-ledger') throw new Error('Not an Edge Ledger backup');
      if (!confirm(`Restore ${d.trades.length} trades and ${d.shots.length} screenshots? This replaces what is in this browser now.`)) return;
      await Promise.all(['trades', 'shots'].map(dbClear));
      for (const t of d.trades) await dbPut('trades', t);
      for (const s of d.shots) await dbPut('shots', { ...s, blob: await (await fetch(s.blob)).blob() });
      await dbPut('kv', d.settings, 'settings'); await dbPut('kv', d.risk, 'risk'); if (d.extra) await extraRestore(d.extra); location.reload();
    } catch (e) { toast('Restore failed: ' + e.message); }
  };
  inp.click();
}

/* ---------- demo data ---------- */
async function loadDemo() {
  const syms = [['MNQZ6', 21450, 2], ['MESZ6', 6120, 5], ['NQZ6', 21450, 20]], setups = S.settings.setups, regs = S.settings.regimes;
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const d = new Date(); d.setDate(d.getDate() - 60);
  for (let day = 0; day < 60; day++, d.setDate(d.getDate() + 1)) {
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    const n = 1 + Math.floor(rnd() * 5);
    for (let i = 0; i < n; i++) {
      const [sym, px, pv] = syms[Math.floor(rnd() * (rnd() < .8 ? 2 : 3))], side = rnd() < .55 ? 'Long' : 'Short', entry = +(px + (rnd() - .5) * 200).toFixed(2);
      const stopPts = pv >= 5 ? 4 : 20, win = rnd() < .52, move = win ? stopPts * (0.8 + rnd() * 2.2) : -stopPts * (0.4 + rnd() * 0.7), dir = side === 'Long' ? 1 : -1;
      const qty = 1 + Math.floor(rnd() * (pv >= 20 ? 1 : 4)), h = 8 + Math.floor(rnd() * 6);
      await dbPut('trades', { id: uid(), date: isoDate(d), time: `${pad(h)}:${pad(Math.floor(rnd() * 60))}`, exitTime: '', instrument: sym, side, qty, entry, exit: +(entry + dir * move).toFixed(2),
        stop: +(entry - dir * stopPts).toFixed(2), fees: +(qty * (pv >= 20 ? 4.5 : 1.2)).toFixed(2), pnlOverride: null, setup: setups[Math.floor(rnd() * setups.length)], regime: regs[Math.floor(rnd() * regs.length)],
        tags: rnd() < .3 ? ['A+'] : rnd() < .2 ? ['FOMO'] : [], rulesFollowed: rnd() > .18, notes: '',
        account: rnd() < .6 ? 'Eval 50K A' : 'Eval 50K B', mfe: Math.round(Math.abs(move) / 0.25 * (win ? 1 + rnd() * .6 : rnd() * .5)), mae: Math.round(stopPts / 0.25 * rnd() * (win ? .5 : 1)), postExit: Math.round(rnd() * 30) });
    }
  }
  S.trades = await dbAll('trades'); await demoExtras(); renderAll();
}

/* ---------- nav ---------- */
const TITLES = { dashboard: ['Dashboard', 'Your performance at a glance'], trades: ['Trades', ''], calendar: ['Performance calendar', 'Pick a day, a month or a year to review'], reports: ['Reports', 'Where your edge comes from'],
  sessions: ['Prepare & review sessions', 'Plan the day before the open, then grade your read after the close'], evaluations: ['Evaluations', 'Prop account equity, drawdown and targets'], rules: ['Trading rules', 'Build consistency one rule at a time'],
  risk: ['Risk Guard', 'Daily limits, matching the ATAS Risk Management window'], settings: ['Settings', 'Instruments, lists and backups'] };
const NO_FILTERS = ['risk', 'settings', 'sessions', 'evaluations', 'rules'];
function show(v) { S.view = v; $('#pageTitle').textContent = TITLES[v][0]; $('#pageSub').textContent = TITLES[v][1]; $$('#nav button').forEach(b => b.classList.toggle('active', b.dataset.view === v)); $$('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + v)); $('#filters').classList.toggle('hidden', NO_FILTERS.includes(v)); render(); }
function render() { ({ dashboard: renderDashboard, trades: renderTrades, calendar: renderCalendar, reports: renderReports, sessions: renderSessions, evaluations: renderEvaluations, rules: renderRules, risk: renderRisk, settings: renderSettings })[S.view](); updateBadge(); }
function renderAll() { refreshFilterOptions(); render(); }
$$('#nav button').forEach(b => b.onclick = () => show(b.dataset.view));
$('#hdrNew').onclick = () => openTrade(null); $('#hdrImport').onclick = openImport;
$('#filterToggle').onclick = () => $('#filters').classList.toggle('open');
$$('#filters input, #filters select').forEach(el => el.onchange = render);
$('#fClear').onclick = () => { $$('#filters input, #filters select').forEach(el => el.value = ''); render(); };
window.addEventListener('resize', () => { clearTimeout(window._rz); window._rz = setTimeout(render, 150); });
setInterval(updateBadge, 60000);

async function init() {
  db = await openDB();
  [S.trades, S.shots] = await Promise.all([dbAll('trades'), dbAll('shots')]);
  const st = await dbGet('kv', 'settings'), rk = await dbGet('kv', 'risk');
  if (st) S.settings = { ...S.settings, ...st }; if (rk) S.risk = { ...DEFAULT_RISK, ...rk };
  await loadExtra(); await loadCaptureSettings();
  renderAll();
}
