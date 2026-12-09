/* Edge Ledger — performance calendar, session prep/review, evaluations, trading rules, extra stats. */
'use strict';

/* ---------- extra state ---------- */
const DEFAULT_TICKS = { ES: 0.25, MES: 0.25, NQ: 0.25, MNQ: 0.25, YM: 1, MYM: 1, RTY: 0.1, M2K: 0.1, CL: 0.01, MCL: 0.01, GC: 0.1, MGC: 0.1, SI: 0.005, ZB: 0.03125, ZN: 0.015625, '6E': 0.00005 };
Object.assign(S, { sessions: {}, accounts: [], rules: [], ruleChecks: {}, calMode: 'month', calDay: null, sesDate: null, sesTab: 'editor', evalAcc: null, evalView: 'single' });
async function loadExtra() {
  const [se, ac, ru, rc] = await Promise.all(['sessions', 'accounts', 'rules', 'ruleChecks'].map(k => dbGet('kv', k)));
  S.sessions = se || {}; S.accounts = ac || []; S.rules = ru || []; S.ruleChecks = rc || {};
  S.settings.tickSizes = { ...DEFAULT_TICKS, ...(S.settings.tickSizes || {}) };
}
const saveKV = k => dbPut('kv', S[k], k);
async function extraBackup() { return { sessions: S.sessions, accounts: S.accounts, rules: S.rules, ruleChecks: S.ruleChecks }; }
async function extraRestore(e) { for (const k of ['sessions', 'accounts', 'rules', 'ruleChecks']) if (e[k]) await dbPut('kv', e[k], k); }
function tickSize(instr) { const t = S.settings.tickSizes || DEFAULT_TICKS; return t[rootSymbol(instr)] ?? 0.25; }
function realizedTicks(t) { if (t.entry == null || t.exit == null) return null; return (t.exit - t.entry) * (t.side === 'Short' ? -1 : 1) / tickSize(t.instrument); }
const sum = a => a.reduce((x, y) => x + y, 0);
const avg = a => a.length ? sum(a) / a.length : null;
const fmtDate = (d, o = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) => new Date(d + 'T12:00').toLocaleDateString(undefined, o);
const addDays = (d, n) => { const x = new Date(d + 'T12:00'); x.setDate(x.getDate() + n); return isoDate(x); };
function dailyMap(list) { const m = {}; list.forEach(t => m[t.date] = (m[t.date] || 0) + netPnl(t)); return m; }

/* ---------- dashboard extras ---------- */
function streaks(list) {
  const days = Object.entries(dailyMap(list)).sort((a, b) => a[0].localeCompare(b[0]));
  let cur = 0, bestW = 0, worstL = 0, run = 0;
  days.forEach(([, v]) => { if (v > 0) run = run > 0 ? run + 1 : 1; else if (v < 0) run = run < 0 ? run - 1 : -1; else run = 0; bestW = Math.max(bestW, run); worstL = Math.min(worstL, run); });
  cur = run; return { cur, bestW, worstL: -worstL };
}
function extStats(list) {
  const pn = list.map(netPnl).sort((a, b) => a - b), n = pn.length, m = avg(pn) || 0;
  const median = n ? (n % 2 ? pn[(n - 1) / 2] : (pn[n / 2 - 1] + pn[n / 2]) / 2) : null;
  const sd = n > 1 ? Math.sqrt(sum(pn.map(v => (v - m) ** 2)) / (n - 1)) : 0;
  const skew = n > 2 && sd ? sum(pn.map(v => ((v - m) / sd) ** 3)) * n / ((n - 1) * (n - 2)) : null;
  const dv = Object.values(dailyMap(list)), dm = avg(dv) || 0, dsd = dv.length > 1 ? Math.sqrt(sum(dv.map(v => (v - dm) ** 2)) / (dv.length - 1)) : 0;
  const sharpe = dsd ? dm / dsd * Math.sqrt(252) : null;
  const q = list.filter(t => t.mfe > 0 && realizedTicks(t) != null).map(t => Math.max(0, Math.min(1, realizedTicks(t) / t.mfe)));
  const post = list.filter(t => t.postExit != null).map(t => Number(t.postExit));
  const mae = list.filter(t => t.mae != null).map(t => Number(t.mae));
  // recovery stretch: longest run of trading days spent below a previous equity high
  let eq = 0, peak = 0, under = 0, longest = 0;
  Object.entries(dailyMap(list)).sort((a, b) => a[0].localeCompare(b[0])).forEach(([, v]) => { eq += v; if (eq >= peak) { peak = eq; under = 0; } else longest = Math.max(longest, ++under); });
  return { median, skew, sharpe, exitQ: avg(q), post: avg(post), mae: avg(mae), recovery: longest, sd };
}
function dashExtras(list) {
  const s = stats(list), st = streaks(list), x = extStats(list), payoff = s.avgLoss ? s.avgWin / -s.avgLoss : 0;
  const t = v => v == null ? '—' : v.toFixed(1) + ' ticks';
  return `
  <div class="grid kpis mt">
    ${kpi('Day streak', `${Math.abs(st.cur)} day${Math.abs(st.cur) === 1 ? '' : 's'}`, st.cur > 0 ? 'pos' : st.cur < 0 ? 'neg' : '', `${st.cur >= 0 ? 'Green' : 'Red'} now · best W ${st.bestW} · worst L ${st.worstL}`)}
    ${kpi('Payoff ratio', payoff.toFixed(2), payoff >= 1 ? 'pos' : 'neg', `W $${fmtShort(s.avgWin)} · L $${fmtShort(Math.abs(s.avgLoss))}`, gauge(Math.min(1, payoff / 3), payoff >= 1 ? C.good : C.bad))}
    ${kpi('Exit quality', x.exitQ == null ? '—' : (x.exitQ * 100).toFixed(0) + '%', '', 'Share of max favourable move kept', gauge(x.exitQ ?? 0, C.acc2))}
    ${kpi('Avg post-exit move', t(x.post), '', 'Further move in your favour after exit')}
    ${kpi('Avg MAE', t(x.mae), '', 'Average heat taken per trade')}
  </div>
  <div class="grid half mt">
    <div class="card"><h3>Trade P&L distribution<span class="hint">Histogram</span></h3><canvas class="chart" id="cDist2" style="height:220px"></canvas>
      <div class="statrow"><div><span>Median</span><b class="${cls(x.median)}">${x.median == null ? '—' : money(x.median)}</b></div><div><span>Skew</span><b>${x.skew == null ? '—' : x.skew.toFixed(2)}</b></div><div><span>Sharpe (daily, annualised)</span><b>${x.sharpe == null ? '—' : x.sharpe.toFixed(2)}</b></div></div></div>
    <div class="card"><h3>Equity health</h3><canvas class="chart" id="cUnder" style="height:220px"></canvas>
      <div class="statrow"><div><span>Net change</span><b class="${cls(s.net)}">${money(s.net)}</b></div><div><span>Max drawdown</span><b class="neg">${money(-s.mdd)}</b></div><div><span>Longest recovery</span><b>${x.recovery} day${x.recovery === 1 ? '' : 's'}</b></div></div></div>
  </div>`;
}
function gauge(frac, col) {
  frac = Math.max(0, Math.min(1, frac || 0)); const r = 22, c = Math.PI * r;
  return `<svg class="ring" width="62" height="38" viewBox="0 0 62 38"><path d="M9 33a22 22 0 0144 0" fill="none" stroke="#222a3d" stroke-width="6" stroke-linecap="round"/><path d="M9 33a22 22 0 0144 0" fill="none" stroke="${col}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${c * frac} ${c}"/></svg>`;
}
function histogram(c, vals) {
  if (!vals.length) return barChart(c, []);
  const lo = Math.min(...vals), hi = Math.max(...vals), bins = Math.min(24, Math.max(6, Math.ceil(Math.sqrt(vals.length) * 1.5))), w = (hi - lo) / bins || 1;
  const items = Array.from({ length: bins }, (_, i) => ({ a: lo + w * i, b: lo + w * (i + 1), v: 0 }));
  vals.forEach(p => items[Math.min(bins - 1, Math.floor((p - lo) / w))].v++);
  barChart(c, items.map(it => ({ l: fmtShort((it.a + it.b) / 2), v: it.v, col: (it.a + it.b) / 2 >= 0 ? C.good : C.bad, tip: `${money(it.a)} to ${money(it.b)}`, fmt: v => v + ' trades' })));
}
function dashExtrasCharts(list) {
  histogram($('#cDist2'), list.map(netPnl));
  let eq = 0, peak = 0; const days = Object.entries(dailyMap(list)).sort((a, b) => a[0].localeCompare(b[0]));
  lineChart($('#cUnder'), [{ y: 0, label: days[0]?.[0] || '' }, ...days.map(([d, v]) => { eq += v; peak = Math.max(peak, eq); return { y: eq - peak, label: d, sub: 'drawdown from high' }; })], { color: C.bad });
}

/* ---------- performance calendar ---------- */
function periodSummary(list, label) {
  const s = stats(list), dm = dailyMap(list), days = Object.entries(dm).sort((a, b) => b[1] - a[1]);
  const hi = [], fo = [];
  if (!list.length) return { s, text: `${label}: no trades.`, hi: ['No executions in this period.', 'Net P&L and win rate need trades.'], fo: ['Pick another day to review performance.'] };
  if (days.length > 1) { hi.push(`Best day ${fmtDate(days[0][0], { month: 'short', day: 'numeric' })}: ${money(days[0][1])}`); hi.push(`Worst day ${fmtDate(days[days.length - 1][0], { month: 'short', day: 'numeric' })}: ${money(days[days.length - 1][1])}`); }
  const best = [...list].sort((a, b) => netPnl(b) - netPnl(a))[0]; hi.push(`Best trade: ${best.instrument} ${best.side.toLowerCase()} ${money(netPnl(best))}${best.setup ? ' (' + best.setup + ')' : ''}`);
  const setups = groupBy(list, t => t.setup || 'No setup').sort((a, b) => b.net - a.net);
  if (setups.length > 1) hi.push(`Top setup: ${setups[0].k} ${money(setups[0].net)} over ${setups[0].n} trades`);
  const broken = list.filter(t => t.rulesFollowed === false); if (broken.length) { const bn = sum(broken.map(netPnl)); fo.push(`${broken.length} trade${broken.length > 1 ? 's' : ''} broke your rules (${money(bn)}). ${bn < 0 ? 'That cost you money; review them first.' : ''}`); }
  if (s.avgLoss && Math.abs(s.avgLoss) > s.avgWin) fo.push(`Average loss (${money(Math.abs(s.avgLoss), false)}) is bigger than average win (${money(s.avgWin, false)}). Check stop placement and early exits.`);
  const hours = groupBy(list, t => (t.time || '00').slice(0, 2) + ':00').filter(h => h.n >= 2).sort((a, b) => a.net - b.net);
  if (hours.length > 1 && hours[0].net < 0) fo.push(`Your weakest hour is ${hours[0].k} (${money(hours[0].net)}). Consider sitting it out.`);
  if (setups.length > 1 && setups[setups.length - 1].net < 0) fo.push(`"${setups[setups.length - 1].k}" lost ${money(setups[setups.length - 1].net)}. Is it still worth trading?`);
  const x = extStats(list); if (x.exitQ != null && x.exitQ < 0.5) fo.push(`You keep ${(x.exitQ * 100).toFixed(0)}% of the best move on average. Look at your exits.`);
  if (!fo.length) fo.push('Clean period. Keep doing what you did and log screenshots of your best setups.');
  return { s, hi, fo, text: `${label} you took ${s.n} trade${s.n === 1 ? '' : 's'} for a net of ${money(s.net)}.` };
}
function renderCalendar() {
  const all = filtered(); const today = isoDate(new Date());
  if (!S.calMonth) { const last = [...S.trades].sort((a, b) => b.date.localeCompare(a.date))[0]; S.calMonth = (last?.date || today).slice(0, 7); }
  if (!S.calDay) S.calDay = [...all].sort((a, b) => b.date.localeCompare(a.date))[0]?.date || today;
  const [y, mo] = S.calMonth.split('-').map(Number), mode = S.calMode;
  const scope = mode === 'day' ? all.filter(t => t.date === S.calDay) : mode === 'month' ? all.filter(t => t.date.startsWith(S.calMonth)) : mode === 'year' ? all.filter(t => t.date.startsWith(String(y))) : all;
  const label = mode === 'day' ? `On ${fmtDate(S.calDay)}` : mode === 'month' ? `In ${new Date(y, mo - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' })}` : mode === 'year' ? `In ${y}` : 'Across all your history';
  const P = periodSummary(scope, label), s = P.s;
  const byDay = {}; all.forEach(t => (byDay[t.date] ||= []).push(t));
  let calHtml = '';
  if (mode === 'year') {
    calHtml = `<div class="yeargrid">${Array.from({ length: 12 }, (_, m) => {
      const first = new Date(y, m, 1), nd = new Date(y, m + 1, 0).getDate(), off = (first.getDay() + 6) % 7; let net = 0, cells = '';
      for (let i = 0; i < off; i++) cells += '<i></i>';
      for (let d = 1; d <= nd; d++) { const ds = `${y}-${pad(m + 1)}-${pad(d)}`, ts = byDay[ds] || [], p = sum(ts.map(netPnl)); net += p;
        cells += `<i class="${ts.length ? (p >= 0 ? 'w' : 'l') : ''}" style="${ts.length ? `opacity:${0.35 + Math.min(0.65, Math.abs(p) / 600)}` : ''}" data-day="${ds}" title="${ds} ${ts.length ? money(p) : ''}"></i>`; }
      return `<div class="ymonth" data-month="${y}-${pad(m + 1)}"><div class="ym-h"><b>${first.toLocaleString(undefined, { month: 'short' })}</b><span class="${cls(net)}">${net ? money(net) : ''}</span></div><div class="ym-g">${cells}</div></div>`;
    }).join('')}</div>`;
  } else if (mode === 'all') {
    const months = {}; all.forEach(t => months[t.date.slice(0, 7)] = (months[t.date.slice(0, 7)] || 0) + netPnl(t));
    calHtml = `<canvas class="chart" id="cMonths"></canvas>`;
    setTimeout(() => barChart($('#cMonths'), Object.entries(months).sort().map(([k, v]) => ({ l: k.slice(2), v, tip: k }))));
  } else {
    const first = new Date(y, mo - 1, 1), days = new Date(y, mo, 0).getDate(), offset = (first.getDay() + 6) % 7; let cells = '', week = 0, wkN = 0, wk = 1;
    for (let i = 0; i < offset; i++) cells += '<div class="d empty"></div>';
    for (let d = 1; d <= days; d++) {
      const ds = `${y}-${pad(mo)}-${pad(d)}`, ts = byDay[ds] || [], p = sum(ts.map(netPnl)); week += p; wkN += ts.length;
      cells += `<div class="d ${ts.length ? (p >= 0 ? 'win' : 'loss') : ''} ${ds === today ? 'today' : ''} ${ds === S.calDay ? 'sel' : ''}" data-day="${ds}"><div class="dn">${d}</div>${ts.length ? `<div class="p ${cls(p)}">${(p < 0 ? '-' : '+') + '$' + fmtShort(Math.abs(p))}</div><div class="note">${ts.length} trade${ts.length > 1 ? 's' : ''}</div>` : ''}</div>`;
      if ((offset + d) % 7 === 0 || d === days) {
        if (d === days) for (let k = (offset + d) % 7; k && k < 7; k++) cells += '<div class="d empty"></div>';
        cells += `<div class="wk"><div class="note">W${wk++}</div><div class="${cls(week)}" style="font-weight:700">${money(week)}</div><div class="note">${wkN} trades</div></div>`; week = 0; wkN = 0;
      }
    }
    calHtml = `<div class="cal">${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su', 'Week'].map(h => `<div class="h">${h}</div>`).join('')}${cells}</div>`;
  }
  const dayTrades = (byDay[S.calDay] || []).sort((a, b) => tradeTs(a).localeCompare(tradeTs(b)));
  const navLabel = mode === 'year' || mode === 'all' ? String(y) : new Date(y, mo - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' });
  $('#view-calendar').innerHTML = `
  <div class="card"><h3>KPIs<span class="hint">${s.n} trades</span></h3>
    <div class="kstrip">${[['Net P&L', money(s.net), cls(s.net)], ['Win rate', (s.winRate * 100).toFixed(0) + '%'], ['Avg win', money(s.avgWin, false), 'pos'], ['Avg loss', money(s.avgLoss), 'neg'], ['Profit factor', s.pf === Infinity ? '∞' : s.pf.toFixed(2)], ['Expectancy', money(s.expectancy), cls(s.expectancy)], ['Trades won', s.wins, 'pos'], ['Trades lost', s.losses, 'neg']].map(([l, v, c]) => `<div class="ks"><span>${l}</span><b class="${c || ''}">${s.n ? v : '—'}</b></div>`).join('')}</div>
    <div class="summary"><div class="section-h" style="margin:16px 0 4px">Summary</div><div class="sumtext">${esc(P.text)} <span class="pill">NET ${money(s.net)}</span><span class="pill">${s.n} TRADES</span><span class="pill">WR ${(s.winRate * 100).toFixed(0)}%</span></div></div>
    <div class="grid half mt"><div class="hl"><div class="hl-h">Highlights</div><ul>${P.hi.map(h => `<li>${esc(h)}</li>`).join('')}</ul></div><div class="hl focus"><div class="hl-h">Focus · what to review</div><ul>${P.fo.map(h => `<li>${esc(h)}</li>`).join('')}</ul></div></div>
  </div>
  <div class="grid two mt">
    <div class="card"><div class="toolbar"><button class="ghost" id="calPrev">‹</button><strong style="font-size:15px;min-width:150px;text-align:center">${navLabel}</strong><button class="ghost" id="calNext">›</button><span class="spacer"></span>
      <div class="seg">${[['today', 'Today'], ['month', 'Month'], ['year', 'Year'], ['all', 'All']].map(([k, l]) => `<button data-cm="${k}" class="${(k === mode || (k === 'today' && mode === 'day')) ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      ${calHtml}<p class="note" style="margin:12px 0 0">Click a day to see its trades on the right.</p></div>
    <div class="card"><h3>Trades<span class="hint">${fmtDate(S.calDay)}</span></h3>
      ${dayTrades.length ? `<div class="tablewrap"><table><tr><th>Time</th><th>Symbol</th><th>Side</th><th class="num">P&L</th><th>Excursion</th></tr>${dayTrades.map(t => `<tr data-id="${t.id}"><td>${esc(t.time)}</td><td class="sym">${esc(t.instrument)}</td><td><span class="side ${esc(t.side)}">${esc(t.side)}</span></td><td class="num"><span class="pnl ${cls(netPnl(t))}">${money(netPnl(t))}</span></td><td>${excursionBar(t)}</td></tr>`).join('')}</table></div>
        <div class="statrow"><div><span>Day net</span><b class="${cls(sum(dayTrades.map(netPnl)))}">${money(sum(dayTrades.map(netPnl)))}</b></div><div><span>Screenshots</span><b>${S.shots.filter(x => dayTrades.some(t => t.id === x.tradeId)).length}</b></div><div><span>Prep</span><b>${S.sessions[S.calDay] ? '<a href="#" id="openPrep" style="color:var(--accent2)">Open</a>' : '<a href="#" id="openPrep" style="color:var(--muted)">None, add</a>'}</b></div></div>`
        : `<div class="emptybox">📅 <b>No trades on this day</b><div class="note">Nothing to list for this date.</div></div>`}
    </div>
  </div>`;
  const shift = n => { if (mode === 'year' || mode === 'all') S.calMonth = `${y + n}-${pad(mo)}`; else { const dd = new Date(y, mo - 1 + n, 1); S.calMonth = `${dd.getFullYear()}-${pad(dd.getMonth() + 1)}`; } if (mode === 'day') S.calMode = 'month'; renderCalendar(); };
  $('#calPrev').onclick = () => shift(-1); $('#calNext').onclick = () => shift(1);
  $$('[data-cm]').forEach(b => b.onclick = () => { const k = b.dataset.cm; if (k === 'today') { S.calDay = today; S.calMonth = today.slice(0, 7); S.calMode = 'day'; } else S.calMode = k; renderCalendar(); });
  $$('#view-calendar [data-day]').forEach(c => c.onclick = e => { e.stopPropagation(); S.calDay = c.dataset.day; S.calMonth = c.dataset.day.slice(0, 7); if (S.calMode !== 'month') S.calMode = 'day'; renderCalendar(); });
  $$('#view-calendar [data-month]').forEach(c => c.onclick = () => { S.calMonth = c.dataset.month; S.calMode = 'month'; renderCalendar(); });
  $$('#view-calendar tr[data-id]').forEach(tr => tr.onclick = () => openTrade(tr.dataset.id));
  if ($('#openPrep')) $('#openPrep').onclick = e => { e.preventDefault(); S.sesDate = S.calDay; S.sesTab = 'editor'; show('sessions'); };
}
function excursionBar(t) {
  const r = realizedTicks(t); if (!(t.mfe > 0) && !(t.mae > 0)) return '<span class="note">—</span>';
  const mx = Math.max(t.mfe || 0, t.mae || 0, Math.abs(r || 0), 1), w = v => Math.min(50, Math.abs(v) / mx * 50);
  return `<div class="exc" title="MAE ${t.mae ?? '?'} · realised ${r?.toFixed(0)} · MFE ${t.mfe ?? '?'} ticks"><i class="mae" style="width:${w(t.mae || 0)}%"></i><i class="mid"></i><i class="mfe" style="width:${w(t.mfe || 0)}%"></i>${r != null ? `<i class="dot" style="left:calc(50% + ${Math.max(-50, Math.min(50, r / mx * 50))}%)"></i>` : ''}</div>`;
}

/* ---------- prepare & review sessions ---------- */
const BIAS = ['Bullish', 'Bearish', 'Neutral', 'Range', 'Unclear'];
function sessionFor(d) { return S.sessions[d] ||= { date: d, mode: 'live', market: 'GENERAL', htfBias: '', intradayBias: '', dayRisk: '', theme: '', context: [], htfNotes: '', intradayNotes: '', areas: [], scenarios: [], planned: [], charts: [], review: { accuracy: 0, execution: 0, outcome: '', note: '' } }; }
let sesSaveT; function saveSessions() { clearTimeout(sesSaveT); sesSaveT = setTimeout(() => saveKV('sessions'), 300); }
function renderSessions() {
  const d = S.sesDate ||= isoDate(new Date()); const v = $('#view-sessions');
  const tabs = `<div class="toolbar"><div class="seg"><button data-st="editor" class="${S.sesTab === 'editor' ? 'on' : ''}">✎ Editor</button><button data-st="overview" class="${S.sesTab === 'overview' ? 'on' : ''}">↗ Overview</button></div></div>`;
  if (S.sesTab === 'overview') { v.innerHTML = tabs + sessionsOverview(); bindTabs(); $$('#view-sessions tr[data-d]').forEach(tr => tr.onclick = () => { S.sesDate = tr.dataset.d; S.sesTab = 'editor'; renderSessions(); }); return; }
  const exists = !!S.sessions[d], ses = exists ? S.sessions[d] : sessionFor(d); if (!exists) delete S.sessions[d];
  const trades = S.trades.filter(t => t.date === d), ts = stats(trades), withBias = ses.intradayBias && ses.intradayBias !== 'Neutral' ? trades.filter(t => (ses.intradayBias === 'Bullish' && t.side === 'Long') || (ses.intradayBias === 'Bearish' && t.side === 'Short')).length : 0;
  const rv = ses.review || {}, sel = (k, opts, ph) => `<select data-k="${k}"><option value="">${ph}</option>${opts.map(o => `<option ${ses[k] === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
  const sec = (id, icon, title, body) => `<details class="sec" open><summary><span class="sec-i">${icon}</span>${title}</summary><div class="sec-b">${body}</div></details>`;
  const list = (k, ph) => `<div class="plist">${(ses[k] || []).map((it, i) => `<div class="pitem"><span class="dotb"></span><input data-list="${k}" data-i="${i}" value="${esc(it)}" placeholder="${ph}"><button class="link" data-del-list="${k}" data-i="${i}">×</button></div>`).join('')}</div><button class="ghost sm" data-add-list="${k}">+ Add point</button>`;
  v.innerHTML = tabs + `
  <div class="card prep">
    <div class="toolbar"><div><div class="eyebrow">Your prep</div><h2 style="margin:0;font-size:19px">Pre-session prep</h2></div><span class="spacer"></span>
      <button class="ghost" id="sPrev">‹</button><input type="date" id="sDate" value="${d}"><button class="ghost" id="sNext">›</button><button class="ghost" id="sToday">Today</button>
      <div class="seg"><button data-mode="live" class="${ses.mode !== 'research' ? 'on' : ''}">● Live</button><button data-mode="research" class="${ses.mode === 'research' ? 'on' : ''}">⚗ Research</button></div>
      ${exists ? '<button class="ghost danger-t" id="sReset">Reset</button>' : ''}</div>
    ${ses.mode === 'research' ? '<div class="pill" style="margin-bottom:10px">Research session · not counted in live stats</div>' : ''}
    <div class="grid two" style="grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)">
      <div class="sub-card"><div class="eyebrow">Performance score card</div><b>Pre-session · ${d}</b>
        <div class="grid half" style="margin-top:12px"><div>${meter(`Accuracy · how well your read matched the market|${rv.accuracy ? rv.accuracy + '/5' : '–'}`, rv.accuracy || 0, 5)}</div><div>${meter(`Execution · how closely you followed the plan|${rv.execution ? rv.execution + '/5' : '–'}`, rv.execution || 0, 5)}</div></div>
        <div class="statrow"><div><span>Trades</span><b>${ts.n}</b></div><div><span>Net P&L</span><b class="${cls(ts.net)}">${money(ts.net)}</b></div><div><span>Win rate</span><b>${(ts.winRate * 100).toFixed(0)}%</b></div><div><span>With bias</span><b>${withBias}</b></div></div>
        <details class="matched"><summary>Matched trades <span class="pill">${trades.length}</span></summary>${trades.map(t => `<div class="mt-row" data-id="${t.id}"><span>${esc(t.time)}</span><span class="sym">${esc(t.instrument)}</span><span class="side ${esc(t.side)}">${esc(t.side)}</span><span class="pnl ${cls(netPnl(t))}">${money(netPnl(t))}</span></div>`).join('') || '<div class="note">No trades on this date yet.</div>'}</details>
      </div>
      <div class="sub-card"><div class="eyebrow">Self-review</div><b>How did your read perform?</b>
        <div class="section-h">Accuracy rating</div><div class="rate">${[1, 2, 3, 4, 5].map(n => `<button data-acc="${n}" class="${rv.accuracy === n ? 'on' : ''}">${n}</button>`).join('')}</div><div class="mrow"><span>Way off</span><span>Spot on</span></div>
        <div class="section-h">Execution rating</div><div class="rate">${[1, 2, 3, 4, 5].map(n => `<button data-exe="${n}" class="${rv.execution === n ? 'on' : ''}">${n}</button>`).join('')}</div>
        <div class="section-h">Bias outcome</div><div class="rate three">${[['Correct', '✓'], ['Partially right', '◐'], ['Wrong', '✕']].map(([o, i]) => `<button data-out="${o}" class="${rv.outcome === o ? 'on' : ''}">${i} ${o}</button>`).join('')}</div>
        <div class="section-h">Quick note</div><textarea id="qNote" maxlength="280" placeholder="What did you read right, what did you miss?" style="min-height:64px">${esc(rv.note || '')}</textarea>
      </div>
    </div>
    <div class="form mt">
      <label>Focus market<input data-k="market" list="dlMk" value="${esc(ses.market)}"></label>
      <label>HTF bias${sel('htfBias', BIAS, 'Select bias…')}</label><label>Intraday bias${sel('intradayBias', BIAS, 'Select bias…')}</label>
      <label>Day risk limit<input data-k="dayRisk" value="${esc(ses.dayRisk)}" placeholder="e.g. -2R max or $400"></label>
    </div>
    <datalist id="dlMk"><option>GENERAL</option>${[...new Set(S.trades.map(t => rootSymbol(t.instrument)))].map(x => `<option>${esc(x)}</option>`).join('')}</datalist>
  </div>
  ${sec('theme', '⚑', 'Theme', `<textarea data-k="theme" placeholder="What matters most today?">${esc(ses.theme)}</textarea>`)}
  ${sec('context', '▦', 'Context', list('context', 'Add context point… (news, overnight range, levels)'))}
  ${sec('bias', '↗', 'Bias', `<div class="grid half"><label class="lbl">◷ Higher timeframe (HTF)<textarea data-k="htfNotes" placeholder="What's the bigger picture? Daily/4H trend, key levels…">${esc(ses.htfNotes)}</textarea></label><label class="lbl">▤ Intraday<textarea data-k="intradayNotes" placeholder="Today's price action, session flow, key observations…">${esc(ses.intradayNotes)}</textarea></label></div>`)}
  <div class="grid half">
    ${sec('areas', '⌖', 'Key areas', `${ses.areas.map((a, i) => `<div class="pitem"><span class="pill">${a.type === 'zone' ? 'Zone' : 'Level'}</span><input data-obj="areas" data-f="price" data-i="${i}" value="${esc(a.price)}" placeholder="${a.type === 'zone' ? '21400 - 21420' : '21450'}" style="width:140px"><input data-obj="areas" data-f="text" data-i="${i}" value="${esc(a.text)}" placeholder="Why it matters"><button class="link" data-del-obj="areas" data-i="${i}">×</button></div>`).join('')}<div class="grid half"><button class="ghost dash" data-add-area="level">+ Add area</button><button class="ghost dash" data-add-area="zone">⇄ Add zone</button></div>`)}
    ${sec('scen', '⑂', 'Scenarios', `${ses.scenarios.map((a, i) => `<div class="pitem"><span class="side ${a.dir}">${a.dir === 'Long' ? '↑ Long' : '↓ Short'}</span><input data-obj="scenarios" data-f="text" data-i="${i}" value="${esc(a.text)}" placeholder="If… then…"><button class="link" data-del-obj="scenarios" data-i="${i}">×</button></div>`).join('')}<div class="grid half"><button class="ghost dash" data-add-sc="Long">↑ Add long</button><button class="ghost dash" data-add-sc="Short">↓ Add short</button></div>`)}
  </div>
  ${sec('planned', '◇', 'Planned setups', `<div class="chips">${S.settings.setups.map(x => `<button class="chip ${ses.planned.includes(x) ? 'on' : ''}" data-plan="${esc(x)}">${esc(x)}</button>`).join('') || '<span class="note">No setups yet. Add them in Settings.</span>'}</div>`)}
  ${sec('charts', '▣', 'Chart analysis', `${ses.charts.map((c, i) => { const sh = S.shots.find(x => x.id === c.shotId); return `<div class="chartrow"><div class="cimg" data-ci="${i}">${sh ? `<img src="${shotURL(sh)}">` : '<div>🖼<br><span class="note">Click, paste or drop</span></div>'}</div><div style="flex:1;display:flex;flex-direction:column;gap:8px"><input data-obj="charts" data-f="label" data-i="${i}" value="${esc(c.label)}" placeholder="Chart label (e.g. HTF structure, key levels)"><textarea data-obj="charts" data-f="notes" data-i="${i}" placeholder="What are you watching? Key observations for this chart…">${esc(c.notes)}</textarea><div style="text-align:right"><button class="link" data-del-obj="charts" data-i="${i}" style="color:var(--bad)">Remove</button></div></div></div>`; }).join('')}<button class="ghost" id="addChart">🖼 Add chart analysis</button><input type="file" id="cFile" accept="image/*" hidden>`)}`;
  bindTabs();
  const touch = () => { S.sessions[d] = ses; saveSessions(); };
  const rer = () => { touch(); renderSessions(); };
  const go = n => { S.sesDate = addDays(d, n); renderSessions(); };
  $('#sPrev').onclick = () => go(-1); $('#sNext').onclick = () => go(1); $('#sToday').onclick = () => { S.sesDate = isoDate(new Date()); renderSessions(); };
  $('#sDate').onchange = e => { S.sesDate = e.target.value; renderSessions(); };
  if ($('#sReset')) $('#sReset').onclick = () => { if (confirm('Clear the prep and review for this day?')) { delete S.sessions[d]; saveKV('sessions'); renderSessions(); } };
  $$('[data-mode]').forEach(b => b.onclick = () => { ses.mode = b.dataset.mode; rer(); });
  $$('#view-sessions [data-k]').forEach(el => el.oninput = el.onchange = () => { ses[el.dataset.k] = el.value; touch(); });
  $$('[data-acc]').forEach(b => b.onclick = () => { ses.review.accuracy = +b.dataset.acc; rer(); });
  $$('[data-exe]').forEach(b => b.onclick = () => { ses.review.execution = +b.dataset.exe; rer(); });
  $$('[data-out]').forEach(b => b.onclick = () => { ses.review.outcome = b.dataset.out; rer(); });
  $('#qNote').oninput = e => { ses.review.note = e.target.value; touch(); };
  $$('[data-list]').forEach(el => el.oninput = () => { ses[el.dataset.list][+el.dataset.i] = el.value; touch(); });
  $$('[data-add-list]').forEach(b => b.onclick = () => { ses[b.dataset.addList].push(''); rer(); setTimeout(() => { const ins = $$(`[data-list="${b.dataset.addList}"]`); ins[ins.length - 1]?.focus(); }); });
  $$('[data-del-list]').forEach(b => b.onclick = () => { ses[b.dataset.delList].splice(+b.dataset.i, 1); rer(); });
  $$('[data-obj]').forEach(el => el.oninput = () => { ses[el.dataset.obj][+el.dataset.i][el.dataset.f] = el.value; touch(); });
  $$('[data-del-obj]').forEach(b => b.onclick = async () => { const [rm] = ses[b.dataset.delObj].splice(+b.dataset.i, 1); if (rm?.shotId) { await dbDel('shots', rm.shotId); S.shots = S.shots.filter(x => x.id !== rm.shotId); } rer(); });
  $$('[data-add-area]').forEach(b => b.onclick = () => { ses.areas.push({ type: b.dataset.addArea, price: '', text: '' }); rer(); });
  $$('[data-add-sc]').forEach(b => b.onclick = () => { ses.scenarios.push({ dir: b.dataset.addSc, text: '' }); rer(); });
  $$('[data-plan]').forEach(b => b.onclick = () => { const x = b.dataset.plan, i = ses.planned.indexOf(x); i >= 0 ? ses.planned.splice(i, 1) : ses.planned.push(x); rer(); });
  $$('#view-sessions .mt-row').forEach(r => r.onclick = () => openTrade(r.dataset.id));
  $('#addChart').onclick = () => { ses.charts.push({ label: '', notes: '', shotId: null }); rer(); };
  let target = null;
  const attach = async (i, file) => { const c = ses.charts[i]; if (c.shotId) { await dbDel('shots', c.shotId); S.shots = S.shots.filter(x => x.id !== c.shotId); }
    const sh = { id: uid(), tradeId: `session:${d}`, blob: file, shapes: [], caption: c.label, createdAt: Date.now() }; await dbPut('shots', sh); S.shots.push(sh); c.shotId = sh.id; rer(); };
  $$('.cimg').forEach(el => {
    const i = +el.dataset.ci, c = ses.charts[i];
    el.onclick = () => { const sh = S.shots.find(x => x.id === c.shotId); if (sh) openViewer(sh, [sh], async () => { await dbPut('shots', sh); renderSessions(); }); else { target = i; $('#cFile').click(); } };
    el.ondragover = e => { e.preventDefault(); el.classList.add('over'); }; el.ondragleave = () => el.classList.remove('over');
    el.ondrop = e => { e.preventDefault(); const f = [...e.dataTransfer.files].find(f => f.type.startsWith('image/')); if (f) attach(i, f); };
  });
  $('#cFile').onchange = e => { if (e.target.files[0] && target != null) attach(target, e.target.files[0]); };
  document.onpaste = e => { if (S.view !== 'sessions' || !$('#modal').classList.contains('hidden')) return; const f = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'))?.getAsFile(); if (!f) return;
    e.preventDefault(); let i = ses.charts.findIndex(c => !c.shotId); if (i < 0) { ses.charts.push({ label: '', notes: '', shotId: null }); i = ses.charts.length - 1; } attach(i, f); toast('Chart pasted into Chart analysis'); };
}
function bindTabs() { $$('[data-st]').forEach(b => b.onclick = () => { S.sesTab = b.dataset.st; renderSessions(); }); }
function sessionsOverview() {
  const live = Object.values(S.sessions).filter(s => s.mode !== 'research').sort((a, b) => b.date.localeCompare(a.date));
  const dm = dailyMap(S.trades), prepDays = new Set(live.map(s => s.date)), tradedDays = Object.keys(dm);
  const withP = tradedDays.filter(d => prepDays.has(d)).map(d => dm[d]), noP = tradedDays.filter(d => !prepDays.has(d)).map(d => dm[d]);
  const rated = live.filter(s => s.review?.accuracy), outc = live.filter(s => s.review?.outcome);
  return `<div class="grid kpis">
    ${kpi('Sessions prepped', live.length, '', `${Object.values(S.sessions).length - live.length} research`)}
    ${kpi('Avg accuracy', rated.length ? (avg(rated.map(s => s.review.accuracy))).toFixed(1) + '/5' : '—', '', 'Self-rated read quality')}
    ${kpi('Bias correct', outc.length ? (outc.filter(s => s.review.outcome === 'Correct').length / outc.length * 100).toFixed(0) + '%' : '—', '', `${outc.filter(s => s.review.outcome === 'Partially right').length} partially right`)}
    ${kpi('Avg day with prep', withP.length ? money(avg(withP)) : '—', cls(avg(withP)), `${withP.length} days`)}
    ${kpi('Avg day without prep', noP.length ? money(avg(noP)) : '—', cls(avg(noP)), `${noP.length} days`)}
  </div>
  <div class="card mt"><h3>Sessions</h3><div class="tablewrap"><table><tr><th>Date</th><th>Market</th><th>HTF</th><th>Intraday</th><th>Outcome</th><th class="num">Accuracy</th><th class="num">Execution</th><th class="num">Day P&L</th></tr>
  ${Object.values(S.sessions).sort((a, b) => b.date.localeCompare(a.date)).map(s => `<tr data-d="${s.date}"><td>${fmtDate(s.date)}${s.mode === 'research' ? ' <span class="pill">research</span>' : ''}</td><td>${esc(s.market)}</td><td>${esc(s.htfBias || '—')}</td><td>${esc(s.intradayBias || '—')}</td><td>${esc(s.review?.outcome || '—')}</td><td class="num">${s.review?.accuracy || '—'}</td><td class="num">${s.review?.execution || '—'}</td><td class="num">${dm[s.date] != null ? `<span class="pnl ${cls(dm[s.date])}">${money(dm[s.date])}</span>` : '—'}</td></tr>`).join('') || '<tr><td colspan="8" class="note" style="text-align:center;padding:24px">No sessions yet. Switch to Editor to plan today.</td></tr>'}</table></div></div>`;
}

/* ---------- evaluations ---------- */
function accountTrades(a) { const def = S.accounts.find(x => x.includeUnassigned); return S.trades.filter(t => t.account === a.name || (!t.account && def && def.id === a.id)).sort((x, y) => tradeTs(x).localeCompare(tradeTs(y))); }
function evalAccount(a) {
  const ts = accountTrades(a), start = +a.start || 0, maxDD = +a.maxDD || 0, target = +a.target || 0; let bal = start, peak = start, eodPeak = start, curDay = null, failed = false, passedAt = null;
  const pts = [{ pl: 0, floor: -maxDD, label: 'Start' }];
  ts.forEach((t, i) => {
    if (a.ddType === 'Trailing (end of day)' && curDay && t.date !== curDay) eodPeak = Math.max(eodPeak, bal);
    curDay = t.date; bal += netPnl(t); peak = Math.max(peak, bal);
    const base = a.ddType === 'Static' ? start : a.ddType === 'Trailing (end of day)' ? eodPeak : peak;
    const floor = Math.min(base - maxDD, a.lockAtStart !== false ? start : Infinity);
    if (bal <= floor) failed = true; if (!passedAt && bal - start >= target && target > 0) passedAt = t.date;
    pts.push({ pl: bal - start, floor: floor - start, label: t.date, sub: `${t.instrument} ${money(netPnl(t))}` });
  });
  const floor = pts[pts.length - 1].floor + start, status = failed ? 'Failed' : passedAt ? 'Passed' : 'In progress';
  return { ts, bal, pl: bal - start, floor, ddLeft: bal - floor, toTarget: Math.max(0, target - (bal - start)), status, pts, passedAt };
}
function renderEvaluations() {
  const v = $('#view-evaluations');
  if (!S.accounts.length) {
    v.innerHTML = `<div class="card empty-state"><div class="logo">EV</div><h2>Track your evaluations</h2><p class="note">Add a prop or evaluation account to follow its equity, drawdown limit and profit target. Trades are matched to an account by the Account field on each trade.</p><div class="toolbar"><button id="evAdd">+ Add account</button></div></div>`;
    $('#evAdd').onclick = () => addAccount(); return;
  }
  const acc = S.accounts.find(a => a.id === S.evalAcc) || S.accounts[0]; S.evalAcc = acc.id;
  const all = S.accounts.map(a => ({ a, e: evalAccount(a) }));
  const hdr = `<div class="hero"><div class="pill">◆ Prop evaluation</div><div class="hero-stats"><div><b>${S.accounts.length}</b><span>Accounts</span></div><div><b>${all.filter(x => x.e.status === 'Passed').length}</b><span>Passed</span></div><div><b>${all.filter(x => x.e.status === 'Failed').length}</b><span>Failed</span></div><div><b>${sum(all.map(x => x.e.ts.length))}</b><span>Trades</span></div></div>
    <span class="spacer"></span><div class="seg"><button data-ev="single" class="${S.evalView === 'single' ? 'on' : ''}">Single</button><button data-ev="all" class="${S.evalView === 'all' ? 'on' : ''}">All accounts</button></div><button class="ghost" id="evAdd">+ Add account</button></div>`;
  const badge = st => `<span class="badge ${st === 'Passed' ? 'ok' : st === 'Failed' ? 'bad' : 'warn'}">${st}</span>`;
  if (S.evalView === 'all') {
    v.innerHTML = hdr + `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr))">${all.map(({ a, e }) => `<div class="card acc-card" data-acc="${a.id}"><h3>${esc(a.name)}<span class="hint">${badge(e.status)}</span></h3>
      <div class="status-big"><span class="pnlbig ${cls(e.pl)}">${money(e.pl)}</span><span class="note">balance ${money(e.bal, false)}</span></div>
      ${meter(`Profit target|${money(Math.max(0, e.pl), false)} / $${a.target}`, e.pl, +a.target)}${meter(`Drawdown used (${esc(a.ddType)})|${money(Math.max(0, a.maxDD - e.ddLeft), false)} / $${a.maxDD}`, a.maxDD - e.ddLeft, +a.maxDD, true)}
      <svg viewBox="0 0 100 30" preserveAspectRatio="none" style="width:100%;height:50px">${(() => { const ys = e.pts.map(p => p.pl), lo = Math.min(...ys, -a.maxDD), hi = Math.max(...ys, +a.target), sp = hi - lo || 1, Y = q => 28 - (q - lo) / sp * 26, X = i => i / Math.max(1, e.pts.length - 1) * 100;
        return `<line x1="0" x2="100" y1="${Y(+a.target)}" y2="${Y(+a.target)}" stroke="${C.good}" stroke-dasharray="2 2" stroke-width=".5"/><polyline fill="none" stroke="${C.bad}" stroke-dasharray="2 2" stroke-width=".6" points="${e.pts.map((p, i) => `${X(i)},${Y(p.floor)}`).join(' ')}"/><polyline fill="none" stroke="${C.acc2}" stroke-width="1.2" vector-effect="non-scaling-stroke" points="${e.pts.map((p, i) => `${X(i)},${Y(p.pl)}`).join(' ')}"/>`; })()}</svg>
      <div class="note">${e.ts.length} trades${e.passedAt ? ' · passed on ' + e.passedAt : ''}</div></div>`).join('')}</div>`;
    bindEval(); $$('.acc-card').forEach(c => c.onclick = () => { S.evalAcc = c.dataset.acc; S.evalView = 'single'; renderEvaluations(); }); return;
  }
  const e = evalAccount(acc), f = (k, l, t = 'number') => `<label>${l}<input data-a="${k}" type="${t}" value="${esc(acc[k])}"></label>`;
  v.innerHTML = hdr + `<div class="card">
    <div class="form" style="grid-template-columns:1.6fr 1.5fr 1fr 1fr 1fr 1fr">
      <label>Account<select id="evSel">${S.accounts.map(a => `<option value="${a.id}" ${a.id === acc.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
      <label>Drawdown type<select data-a="ddType">${['Static', 'Trailing (intraday)', 'Trailing (end of day)'].map(o => `<option ${acc.ddType === o ? 'selected' : ''}>${o}</option>`).join('')}</select></label>
      ${f('start', 'Starting bal.')}${f('maxDD', 'Max DD')}${f('target', 'Profit target')}<label>DD stop<input value="${money(e.floor - acc.start)}" disabled></label>
    </div>
    <div class="form" style="margin-top:10px">${f('name', 'Account name (must match the Account field on trades)', 'text')}<label class="check"><input type="checkbox" data-a="includeUnassigned" ${acc.includeUnassigned ? 'checked' : ''}> Count trades with no account here</label><label class="check"><input type="checkbox" data-a="lockAtStart" ${acc.lockAtStart !== false ? 'checked' : ''}> Trailing stops at starting balance</label><div style="text-align:right"><button class="link" id="evDel" style="color:var(--bad)">Delete account</button></div></div>
    <canvas class="chart mt" id="cEvalAcc" style="height:380px"></canvas>
    <div class="statrow big"><div><span>P/L</span><b class="${cls(e.pl)}">${money(e.pl)}</b><em>${badge(e.status)}</em></div><div><span>DD remaining (${esc(acc.ddType)})</span><b>${money(Math.max(0, e.ddLeft), false)}</b><em class="note">${e.ddLeft > acc.maxDD * .5 ? 'safe margin' : e.ddLeft > 0 ? 'getting close' : 'breached'} · floor ${money(e.floor, false)}</em></div><div><span>Balance</span><b>${money(e.bal, false)}</b></div><div><span>To target</span><b>${money(e.toTarget, false)} / $${(+acc.target).toLocaleString()}</b></div></div>
  </div>`;
  bindEval();
  evalChart($('#cEvalAcc'), e.pts, +acc.target);
  $('#evSel').onchange = ev => { S.evalAcc = ev.target.value; renderEvaluations(); };
  $$('[data-a]').forEach(el => el.onchange = async () => { const k = el.dataset.a; const old = acc.name; acc[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (num(el.value) ?? 0) : el.value;
    if (k === 'includeUnassigned' && acc[k]) S.accounts.forEach(a => { if (a !== acc) a.includeUnassigned = false; });
    if (k === 'name' && old !== acc.name && S.trades.some(t => t.account === old) && confirm(`Rename "${old}" on its ${S.trades.filter(t => t.account === old).length} trades too?`)) for (const t of S.trades.filter(t => t.account === old)) { t.account = acc.name; await dbPut('trades', t); }
    await saveKV('accounts'); renderEvaluations(); });
  $('#evDel').onclick = async () => { if (!confirm(`Delete account "${acc.name}"? Its trades stay in the journal.`)) return; S.accounts = S.accounts.filter(a => a !== acc); S.evalAcc = null; await saveKV('accounts'); renderEvaluations(); };
}
function bindEval() { $('#evAdd').onclick = () => addAccount(); $$('[data-ev]').forEach(b => b.onclick = () => { S.evalView = b.dataset.ev; renderEvaluations(); }); }
async function addAccount() {
  const names = [...new Set(S.trades.map(t => t.account).filter(Boolean))].filter(n => !S.accounts.some(a => a.name === n));
  const name = prompt('Account name. Use the same name as the Account column in your imports.', names[0] || `Evaluation ${S.accounts.length + 1}`); if (!name) return;
  const a = { id: uid(), name, ddType: 'Trailing (end of day)', start: 50000, maxDD: 2500, target: 3000, includeUnassigned: !S.accounts.length && !names.length, lockAtStart: true };
  S.accounts.push(a); S.evalAcc = a.id; S.evalView = 'single'; await saveKV('accounts'); renderEvaluations();
}
function evalChart(c, pts, target) {
  const [x, W, H] = setupCanvas(c), P = 64, B = 26; x.font = '11px Inter, Segoe UI, system-ui';
  const ys = pts.flatMap(p => [p.pl, p.floor]).concat(target); let lo = Math.min(...ys), hi = Math.max(...ys); const pd = (hi - lo) * .1 || 100; lo -= pd; hi += pd;
  const X = i => P + (W - P - 70) * (pts.length === 1 ? 0 : i / (pts.length - 1)), Y = v => 12 + (H - 12 - B) * (1 - (v - lo) / (hi - lo));
  const draw = hv => {
    x.clearRect(0, 0, W, H);
    for (let i = 0; i <= 5; i++) { const v = lo + (hi - lo) * i / 5; x.strokeStyle = C.grid; x.beginPath(); x.moveTo(P, Y(v)); x.lineTo(W - 70, Y(v)); x.stroke(); x.fillStyle = C.txt; x.fillText('$' + fmtShort(v), 6, Y(v) + 4); }
    const tag = (txt, y, col) => { x.fillStyle = col + '33'; const w = x.measureText(txt).width + 12; x.beginPath(); x.roundRect ? x.roundRect(W - 66, y - 9, w, 18, 9) : x.rect(W - 66, y - 9, w, 18); x.fill(); x.fillStyle = col; x.fillText(txt, W - 60, y + 4); };
    x.setLineDash([5, 5]); x.strokeStyle = C.good + 'aa'; x.beginPath(); x.moveTo(P, Y(target)); x.lineTo(W - 70, Y(target)); x.stroke();
    x.strokeStyle = C.bad + 'cc'; x.beginPath(); pts.forEach((p, i) => { i ? x.lineTo(X(i), Y(p.floor)) : x.moveTo(X(i), Y(p.floor)); }); if (pts.length === 1) x.lineTo(W - 70, Y(pts[0].floor)); x.stroke(); x.setLineDash([]);
    tag('Target', Y(target), C.good); tag('Max DD', Y(pts[pts.length - 1].floor), C.bad);
    x.strokeStyle = 'rgba(138,147,168,.35)'; x.beginPath(); x.moveTo(P, Y(0)); x.lineTo(W - 70, Y(0)); x.stroke();
    x.strokeStyle = C.acc2; x.lineWidth = 2.2; x.shadowColor = C.acc2 + '88'; x.shadowBlur = 10; x.beginPath(); pts.forEach((p, i) => i ? x.lineTo(X(i), Y(p.pl)) : x.moveTo(X(i), Y(p.pl))); x.stroke(); x.shadowBlur = 0; x.lineWidth = 1;
    x.fillStyle = C.txt; const step = Math.max(1, Math.ceil(pts.length / 8)); pts.forEach((p, i) => { if (i % step === 0) x.fillText(String(i + 1), X(i) - 3, H - 6); });
    if (hv != null) { x.fillStyle = '#0a0d13'; x.beginPath(); x.arc(X(hv), Y(pts[hv].pl), 5, 0, 7); x.fill(); x.strokeStyle = C.acc2; x.lineWidth = 2.5; x.stroke(); x.lineWidth = 1; }
  };
  draw();
  c.onmousemove = e => { const r = c.getBoundingClientRect(), i = Math.max(0, Math.min(pts.length - 1, Math.round((e.clientX - r.left - P) / (W - P - 70) * (pts.length - 1)))); draw(i); tip(e, `<b class="${cls(pts[i].pl)}">${money(pts[i].pl)}</b> <span class="note">#${i} · ${esc(pts[i].label)} ${pts[i].sub ? '· ' + esc(pts[i].sub) : ''} · floor ${money(pts[i].floor)}</span>`); };
  c.onmouseleave = e => { draw(); tip(e); };
}

/* ---------- trading rules ---------- */
const RULE_TYPES = { manual: ['Checklist (tick it yourself)', false], maxTrades: ['Max trades per day', 'trades'], maxLoss: ['Max daily loss ($)', '$'], stopAlways: ['Stop set on every trade', false], window: ['Only trade between (e.g. 08:30-11:30)', 'window'], maxContracts: ['Max contracts per trade', 'contracts'], noBroken: ['No trades marked "rules broken"', false] };
function ruleCondition(r) { const [l, u] = RULE_TYPES[r.type] || ['?']; return r.type === 'manual' ? 'Manual check' : u ? `${l.replace(/ \(.*\)/, '')}: ${r.value}` : l; }
function ruleResult(r, d, trades) {
  if (r.type === 'manual') { const v = S.ruleChecks[d]?.[r.id]; return v === undefined ? null : !!v; }
  if (!trades.length) return null;
  switch (r.type) {
    case 'maxTrades': return trades.length <= +r.value;
    case 'maxLoss': return sum(trades.map(netPnl)) >= -Math.abs(+r.value);
    case 'stopAlways': return trades.every(t => t.stop != null);
    case 'maxContracts': return trades.every(t => (t.qty || 0) <= +r.value);
    case 'noBroken': return trades.every(t => t.rulesFollowed !== false);
    case 'window': { const [a, b] = String(r.value).split('-').map(s => s.trim()); return trades.every(t => (!a || t.time >= a) && (!b || t.time <= b)); }
  } return null;
}
function ruleDay(d) {
  const trades = S.trades.filter(t => t.date === d), act = S.rules.filter(r => r.active !== false);
  const res = act.map(r => ({ r, ok: ruleResult(r, d, trades) })), app = res.filter(x => x.ok !== null);
  return { res, done: app.filter(x => x.ok).length, total: app.length, rate: app.length ? app.filter(x => x.ok).length / app.length : null, traded: trades.length > 0 };
}
function ruleDays() { const ds = new Set([...S.trades.map(t => t.date), ...Object.keys(S.ruleChecks)]); return [...ds].sort(); }
function renderRules() {
  const v = $('#view-rules'), today = isoDate(new Date()), act = S.rules.filter(r => r.active !== false);
  const days = ruleDays().map(d => ({ d, ...ruleDay(d) })).filter(x => x.rate !== null);
  let streak = 0; for (let i = days.length - 1; i >= 0 && days[i].rate === 1; i--) streak++;
  const td = ruleDay(today), last7 = days.filter(x => x.d > addDays(today, -7)), best = [...days].sort((a, b) => b.rate - a.rate || b.d.localeCompare(a.d))[0];
  const weekStart = addDays(today, -((new Date().getDay() + 6) % 7)), wk = days.filter(x => x.d >= weekStart), wkScore = wk.length ? avg(wk.map(x => x.rate)) : 0;
  const dm = dailyMap(S.trades);
  const ruleStats = act.map(r => { const rs = ruleDays().map(d => ({ d, ok: ruleResult(r, d, S.trades.filter(t => t.date === d)) })).filter(x => x.ok !== null);
    let st = 0; for (let i = rs.length - 1; i >= 0 && rs[i].ok; i--) st++; const okDays = rs.filter(x => x.ok).map(x => dm[x.d]).filter(x => x != null), badDays = rs.filter(x => !x.ok).map(x => dm[x.d]).filter(x => x != null);
    return { r, st, rate: rs.length ? rs.filter(x => x.ok).length / rs.length : null, avgOk: avg(okDays), avgBad: avg(badDays) }; });
  if (!S.rulesMonth) S.rulesMonth = today.slice(0, 7);
  const [y, m] = S.rulesMonth.split('-').map(Number), nd = new Date(y, m, 0).getDate(), off = (new Date(y, m - 1, 1).getDay());
  let heat = ''; const cols = Math.ceil((off + nd) / 7);
  for (let dow = 0; dow < 7; dow++) { heat += `<span class="hm-l">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow]}</span>`;
    for (let c = 0; c < cols; c++) { const dn = c * 7 + dow - off + 1; if (dn < 1 || dn > nd) { heat += '<i class="hm-x"></i>'; continue; } const ds = `${y}-${pad(m)}-${pad(dn)}`, rd = days.find(x => x.d === ds);
      heat += `<i class="hm lv${rd ? (rd.rate === 1 ? 4 : rd.rate >= .66 ? 3 : rd.rate >= .33 ? 2 : 1) : 0} ${ds === today ? 'now' : ''}" title="${ds}${rd ? ` · ${rd.done}/${rd.total} rules` : ''}"></i>`; } }
  v.innerHTML = `
  <div class="hero"><div><div class="pill">◎ Discipline engine</div><div class="hero-stats" style="margin-top:12px"><div><b>${act.length}</b><span>Active rules</span></div><div><b>${streak} day${streak === 1 ? '' : 's'}</b><span>Current streak</span></div><div><b>${td.rate == null ? '—' : (td.rate * 100).toFixed(0) + '%'}</b><span>Today</span></div></div></div></div>
  <div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1.3fr) minmax(0,1.3fr)">
    <div class="card"><div class="eyebrow">Insights & goals</div>
      <div class="statgrid" style="margin-top:8px"><div class="stat"><div class="l">Best day</div><div class="v">${best ? fmtDate(best.d, { month: 'short', day: 'numeric' }) : '—'}</div><div class="note">${best ? (best.rate * 100).toFixed(0) + '%' : ''}</div></div><div class="stat"><div class="l">7-day avg</div><div class="v">${last7.length ? (avg(last7.map(x => x.rate)) * 100).toFixed(0) + '%' : '—'}</div></div></div>
      <div class="section-h">Current streak</div><div class="pnlbig">${streak} days</div>
      <div class="section-h">Weekly score</div><div style="position:relative;width:120px">${gauge(wkScore, wkScore >= .8 ? C.good : wkScore >= .5 ? C.acc2 : C.bad).replace('class="ring"', 'width="120" height="74"')}<b style="position:absolute;left:0;right:0;bottom:2px;text-align:center">${(wkScore * 100).toFixed(0)}%</b></div>
      <div class="section-h">Today's progress</div>${meter(`Rules done|${td.done}/${td.total}`, td.done, td.total || 1)}</div>
    <div class="card"><h3>Daily checklist<span class="hint">Today (${fmtDate(today, { month: 'short', day: 'numeric' })})</span></h3>
      ${act.length ? act.map(r => { const ok = ruleResult(r, today, S.trades.filter(t => t.date === today)); return r.type === 'manual'
        ? `<label class="rule-ck"><input type="checkbox" data-ck="${r.id}" ${ok ? 'checked' : ''}><span>${esc(r.text)}</span></label>`
        : `<div class="rule-ck auto"><span class="dotc ${ok === null ? '' : ok ? 'ok' : 'bad'}">${ok === null ? '·' : ok ? '✓' : '✕'}</span><span>${esc(r.text)}<div class="note">${ok === null ? 'Checked automatically once you trade' : 'Auto · ' + esc(ruleCondition(r))}</div></span></div>`; }).join('') : `<div class="emptybox"><button id="addRules">Add rules</button></div>`}</div>
    <div class="card"><h3>Progress tracker<span class="hint">Completion of daily rules</span></h3>
      <div class="toolbar" style="margin-bottom:10px"><button class="ghost sm" id="rmPrev">‹ Prev</button><b style="flex:1;text-align:center">${new Date(y, m - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' })}</b><button class="ghost sm" id="rmNext">Next ›</button></div>
      <div class="heat" style="grid-template-columns:34px repeat(${cols},1fr)">${heat}</div>
      <div class="mrow" style="justify-content:flex-start;gap:6px;margin-top:10px">Less <i class="hm lv1 key"></i><i class="hm lv2 key"></i><i class="hm lv3 key"></i><i class="hm lv4 key"></i> More</div></div>
  </div>
  <div class="grid mt">
    <div class="card"><h3>Current rules<span class="hint"><button class="ghost sm" id="editRules">✎ Edit rules</button></span></h3>
      <div class="tablewrap"><table><tr><th>Rule</th><th>Condition</th><th class="num">Streak</th><th class="num">Avg P&L kept / broken</th><th class="num">Rate</th></tr>
      ${ruleStats.map(x => `<tr><td>${esc(x.r.text)}</td><td class="note">${esc(ruleCondition(x.r))}</td><td class="num">${x.st}</td><td class="num"><span class="${cls(x.avgOk)}">${x.avgOk == null ? '—' : money(x.avgOk)}</span> / <span class="${cls(x.avgBad)}">${x.avgBad == null ? '—' : money(x.avgBad)}</span></td><td class="num">${x.rate == null ? '—' : (x.rate * 100).toFixed(0) + '%'}</td></tr>`).join('') || '<tr><td colspan="5" class="note">No rules yet</td></tr>'}</table></div></div>
  </div>
  <div class="card mt"><h3>Consistency vs performance<span class="hint">Follow rate compared to equity · last 30 days</span></h3><canvas class="chart" id="cCons" style="height:300px"></canvas>
    <div class="legend"><span><i style="background:${C.acc}"></i>Follow rate</span><span><i style="background:${C.good}"></i>Equity</span></div></div>`;
  $$('[data-ck]').forEach(c => c.onchange = async () => { (S.ruleChecks[today] ||= {})[c.dataset.ck] = c.checked; await saveKV('ruleChecks'); renderRules(); });
  if ($('#addRules')) $('#addRules').onclick = editRules; $('#editRules').onclick = editRules;
  const mv = n => { const dd = new Date(y, m - 1 + n, 1); S.rulesMonth = `${dd.getFullYear()}-${pad(dd.getMonth() + 1)}`; renderRules(); };
  $('#rmPrev').onclick = () => mv(-1); $('#rmNext').onclick = () => mv(1);
  // dual chart
  const c = $('#cCons'), [x, W, H] = setupCanvas(c), P = 46, B = 24, R = 60; x.font = '11px Inter, Segoe UI, system-ui';
  const ds = Array.from({ length: 30 }, (_, i) => addDays(today, i - 29)); let eq = 0; const before = S.trades.filter(t => t.date < ds[0]).reduce((a, t) => a + netPnl(t), 0); eq = 0;
  const series = ds.map(d => { eq += dm[d] || 0; const rd = ruleDay(d); return { d, rate: rd.rate, eq }; });
  const eqs = series.map(s => s.eq), elo = Math.min(0, ...eqs), ehi = Math.max(0, ...eqs) || 1;
  const X = i => P + (W - P - R) * i / 29, Yr = v => 12 + (H - 12 - B) * (1 - v), Ye = v => 12 + (H - 12 - B) * (1 - (v - elo) / (ehi - elo || 1));
  const draw = hv => {
    x.clearRect(0, 0, W, H);
    [0, .25, .5, .75, 1].forEach(v => { x.strokeStyle = C.grid; x.beginPath(); x.moveTo(P, Yr(v)); x.lineTo(W - R, Yr(v)); x.stroke(); x.fillStyle = C.txt; x.fillText((v * 100) + '%', 6, Yr(v) + 4); x.fillText(fmtShort(elo + (ehi - elo) * v), W - R + 8, Yr(v) + 4); });
    [0, 15, 29].forEach(i => { x.fillStyle = C.txt; const l = fmtDate(ds[i], { month: 'short', day: 'numeric' }); x.fillText(l, X(i) - x.measureText(l).width / 2, H - 6); });
    x.strokeStyle = C.good; x.lineWidth = 2; x.beginPath(); series.forEach((s, i) => i ? x.lineTo(X(i), Ye(s.eq)) : x.moveTo(X(i), Ye(s.eq))); x.stroke();
    x.strokeStyle = C.acc; x.beginPath(); let started = false; series.forEach((s, i) => { if (s.rate == null) return; started ? x.lineTo(X(i), Yr(s.rate)) : x.moveTo(X(i), Yr(s.rate)); started = true; }); x.stroke();
    series.forEach((s, i) => { if (s.rate == null) return; x.fillStyle = C.acc; x.beginPath(); x.arc(X(i), Yr(s.rate), hv === i ? 5 : 3, 0, 7); x.fill(); }); x.lineWidth = 1;
    if (hv != null) { x.strokeStyle = 'rgba(238,241,247,.25)'; x.beginPath(); x.moveTo(X(hv), 12); x.lineTo(X(hv), H - B); x.stroke(); }
  };
  draw();
  c.onmousemove = e => { const r = c.getBoundingClientRect(), i = Math.max(0, Math.min(29, Math.round((e.clientX - r.left - P) / (W - P - R) * 29))); draw(i); const s = series[i]; tip(e, `<b>${fmtDate(s.d, { month: 'short', day: 'numeric' })}</b> <span class="note">follow ${s.rate == null ? '—' : (s.rate * 100).toFixed(0) + '%'} · equity ${money(s.eq)}</span>`); };
  c.onmouseleave = e => { draw(); tip(e); };
}
function editRules() {
  const rows = () => S.rules.map((r, i) => `<div class="rule-row"><input type="checkbox" data-ra="${i}" ${r.active !== false ? 'checked' : ''} title="Active"><input data-rt="${i}" value="${esc(r.text)}" placeholder="Rule"><select data-ry="${i}">${Object.entries(RULE_TYPES).map(([k, [l]]) => `<option value="${k}" ${r.type === k ? 'selected' : ''}>${l}</option>`).join('')}</select><input data-rv="${i}" value="${esc(r.value ?? '')}" placeholder="${RULE_TYPES[r.type]?.[1] || '—'}" ${RULE_TYPES[r.type]?.[1] ? '' : 'disabled'} style="width:130px"><button class="link" data-rd="${i}">×</button></div>`).join('');
  const SUG = [['Max 2 losses then stop', 'manual'], ['Stop set on every trade', 'stopAlways'], ['No more than 5 trades', 'maxTrades', 5], ['Daily loss under $500', 'maxLoss', 500], ['Trade only the first 3 hours', 'window', '08:30-11:30'], ['Pre-session prep done', 'manual'], ['No revenge trades', 'noBroken']];
  openModal(`<h2 style="margin-top:0">Edit rules</h2><p class="note">Checklist rules you tick each day. The others are checked automatically from your trades.</p><div id="rrows">${rows()}</div>
    <div class="toolbar mt"><button class="ghost" id="rAdd">+ Add rule</button><span class="note">Suggestions:</span>${SUG.map((s, i) => `<button class="chip" data-sug="${i}">${esc(s[0])}</button>`).join('')}</div>
    <div class="toolbar" style="margin-top:18px"><span class="spacer"></span><button class="ghost" id="rCancel">Cancel</button><button id="rSave">Save rules</button></div>`);
  const orig = JSON.stringify(S.rules); const re = () => { $('#rrows').innerHTML = rows(); bind(); };
  const bind = () => {
    $$('[data-rt]').forEach(e => e.oninput = () => S.rules[+e.dataset.rt].text = e.value);
    $$('[data-rv]').forEach(e => e.oninput = () => S.rules[+e.dataset.rv].value = e.value);
    $$('[data-ra]').forEach(e => e.onchange = () => S.rules[+e.dataset.ra].active = e.checked);
    $$('[data-ry]').forEach(e => e.onchange = () => { S.rules[+e.dataset.ry].type = e.value; re(); });
    $$('[data-rd]').forEach(e => e.onclick = () => { S.rules.splice(+e.dataset.rd, 1); re(); });
  }; bind();
  $('#rAdd').onclick = () => { S.rules.push({ id: uid(), text: '', type: 'manual', value: '', active: true }); re(); };
  $$('[data-sug]').forEach(b => b.onclick = () => { const [t, ty, v] = SUG[+b.dataset.sug]; S.rules.push({ id: uid(), text: t, type: ty, value: v ?? '', active: true }); re(); });
  $('#rCancel').onclick = () => { S.rules = JSON.parse(orig); closeModal(); };
  $('#rSave').onclick = async () => { S.rules = S.rules.filter(r => r.text.trim()); await saveKV('rules'); closeModal(); renderRules(); };
}

/* ---------- demo extras ---------- */
async function demoExtras() {
  if (!S.accounts.length) { S.accounts = [{ id: uid(), name: 'Eval 50K A', ddType: 'Trailing (end of day)', start: 50000, maxDD: 2000, target: 3000, includeUnassigned: true, lockAtStart: true }, { id: uid(), name: 'Eval 50K B', ddType: 'Static', start: 50000, maxDD: 2500, target: 3000, lockAtStart: true }]; await saveKV('accounts'); }
  if (!S.rules.length) { S.rules = [{ id: uid(), text: 'Pre-session prep done', type: 'manual', active: true }, { id: uid(), text: 'Stop set on every trade', type: 'stopAlways', active: true }, { id: uid(), text: 'No more than 4 trades', type: 'maxTrades', value: 4, active: true }, { id: uid(), text: 'Daily loss under $300', type: 'maxLoss', value: 300, active: true }, { id: uid(), text: 'No revenge trades', type: 'noBroken', active: true }]; await saveKV('rules'); }
  const days = [...new Set(S.trades.map(t => t.date))].sort(); let k = 3;
  days.forEach(d => { (S.ruleChecks[d] ||= {})[S.rules[0].id] = (k = (k * 7 + 3) % 10) > 2; }); await saveKV('ruleChecks');
  days.slice(-6).forEach((d, i) => { const s = sessionFor(d); Object.assign(s, { market: 'MNQ', htfBias: i % 3 ? 'Bullish' : 'Range', intradayBias: i % 2 ? 'Bullish' : 'Bearish', dayRisk: '$400', theme: 'Patience at the open; only A+ pullbacks.', context: ['CPI at 8:30', 'Overnight range 21380-21460'], areas: [{ type: 'level', price: '21450', text: 'Prior day high' }, { type: 'zone', price: '21380-21400', text: 'Overnight demand' }], scenarios: [{ dir: 'Long', text: 'Reclaim of 21450 → target 21520' }, { dir: 'Short', text: 'Rejection at PDH → back to 21400' }], planned: ['Pullback'], review: { accuracy: 2 + (i % 4), execution: 3 + (i % 3), outcome: ['Correct', 'Partially right', 'Wrong'][i % 3], note: '' } }); });
  await saveKV('sessions');
}
