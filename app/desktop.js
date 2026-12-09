/* Edge Ledger — chart capture, automatic screenshots on entry / trim / exit, Discord posting, live trade events. */
'use strict';
const DESK = window.desk || null; // present only inside the Windows desktop app
const DEFAULT_CAPTURE = { match: 'ATAS', hotkey: 'Control+Shift+S', onEntry: true, onTrim: false, onExit: true, delayMs: 600, discordOn: false, webhook: '', discordWhen: 'all' };
S.capture = { ...DEFAULT_CAPTURE };
const INBOX = 'inbox';

async function loadCaptureSettings() { const c = await dbGet('kv', 'capture'); S.capture = { ...DEFAULT_CAPTURE, ...(c || {}) }; pushDeskConfig(); }
async function saveCaptureSettings() { await dbPut('kv', S.capture, 'capture'); pushDeskConfig(); }
function pushDeskConfig() { DESK?.configure({ hotkey: S.capture.hotkey, match: S.capture.match, auto: { entry: !!S.capture.onEntry, trim: !!S.capture.onTrim, exit: !!S.capture.onExit } }).then(r => { if (r && r.hotkeyOk === false) toast(`Could not register hotkey ${S.capture.hotkey}. Pick another in Settings.`); }); }
const dataURLToBlob = async u => (await fetch(u)).blob();

/* Grab the chart. Desktop app: finds the chart window by title and captures only that window, so the chart fills and is centred in the image.
   Browser: asks which window to share, then grabs one frame. */
async function grabChart() {
  if (DESK) { const r = await DESK.capture(S.capture.match); if (!r?.dataURL) throw new Error(r?.error || 'No window found'); const b = await dataURLToBlob(r.dataURL); b.sourceName = r.name; return b; }
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('Screen capture is not available here. Use the desktop app, or paste a screenshot.');
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  try { const v = document.createElement('video'); v.srcObject = stream; await v.play(); await new Promise(r => setTimeout(r, 250));
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0); return await new Promise(r => c.toBlob(r, 'image/png')); }
  finally { stream.getTracks().forEach(t => t.stop()); }
}
async function storeShot(blob, tradeId, caption) { const s = { id: uid(), tradeId, blob, shapes: [], caption: caption || '', createdAt: Date.now() }; await dbPut('shots', s); S.shots.push(s); return s; }
function tradeLabel(t) { return `${t.instrument} ${t.side} ×${t.qty}${t.entry != null ? ' @ ' + t.entry : ''}`; }

/* ---------- Discord ---------- */
const validWebhook = u => /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(String(u || '').trim());
async function postDiscord(blob, text) {
  const url = S.capture.webhook.trim(); if (!validWebhook(url)) throw new Error('Discord webhook link is missing or not valid');
  if (DESK) { const r = await DESK.discord(url, await blobToDataURL(blob), text); if (!r.ok) throw new Error(r.error || 'Discord refused the post'); return; }
  const fd = new FormData(); fd.append('payload_json', JSON.stringify({ content: text })); fd.append('files[0]', blob, 'chart.png');
  const r = await fetch(url, { method: 'POST', body: fd }); if (!r.ok) throw new Error('Discord answered ' + r.status);
}
function discordText(t, kind) {
  const p = t && !t.open ? netPnl(t) : null, r = t ? rMultiple(t) : null;
  return [kind ? `**${kind}**` : '**Chart**', t ? `${t.instrument} ${t.side} ×${t.qty}` : '', t?.entry != null ? `in ${t.entry}` : '', t && !t.open && t.exit != null ? `out ${t.exit}` : '', p != null ? `${money(p)}${r != null ? ` (${r.toFixed(2)}R)` : ''}` : '', t?.setup || ''].filter(Boolean).join(' · ');
}
async function maybeDiscord(blob, t, kind, auto) {
  if (!S.capture.discordOn) return; if (auto && S.capture.discordWhen === 'manual') return;
  try { await postDiscord(blob, discordText(t, kind)); toast('Chart sent to Discord'); } catch (e) { toast('Discord: ' + e.message); }
}

/* ---------- manual capture (button in the app, or hotkey) ---------- */
async function captureFromApp() {
  let blob; try { blob = await grabChart(); } catch (e) { return toast('Capture failed: ' + e.message); }
  if (window._tradeAddFiles) { blob.caption = 'Chart'; await window._tradeAddFiles([new File([blob], 'chart.png', { type: 'image/png' })]); return; }
  pickTarget(blob);
}
async function captureFromHotkey(dataURL) {
  const blob = await dataURLToBlob(dataURL); const open = S.trades.filter(t => t.open).sort((a, b) => tradeTs(b).localeCompare(tradeTs(a)))[0];
  if (window._tradeAddFiles) { await window._tradeAddFiles([new File([blob], 'chart.png', { type: 'image/png' })]); return; }
  if (open) { await storeShot(blob, open.id, 'Chart'); toast(`Chart saved to open trade ${tradeLabel(open)}`); maybeDiscord(blob, open, 'Chart', false); }
  else { await storeShot(blob, INBOX, ''); toast('Chart saved to the capture inbox on the Trades page'); }
  DESK?.notify('Edge Ledger', open ? `Chart saved to ${tradeLabel(open)}` : 'Chart saved to the capture inbox'); render();
}
function pickTarget(blob, existingShot) {
  const url = URL.createObjectURL(blob), recent = [...S.trades].sort((a, b) => tradeTs(b).localeCompare(tradeTs(a))).slice(0, 6);
  openModal(`<h2 style="margin-top:0">Where should this chart go?</h2><img class="capprev" src="${url}">
    <div class="optlist">${recent.map(t => `<button data-t="${t.id}"><b>${esc(tradeLabel(t))} <span class="pnl ${cls(netPnl(t))}" style="float:right">${t.open ? 'open' : money(netPnl(t))}</span></b><span class="note">${esc(t.date)} ${esc(t.time || '')} ${esc(t.setup || '')}</span></button>`).join('')}
      <button data-t="__prep"><b>Today's session prep</b><span class="note">Adds it under Chart analysis</span></button>
      ${existingShot ? '' : '<button data-t="__inbox"><b>Decide later</b><span class="note">Keeps it in the capture inbox on the Trades page</span></button>'}</div>
    <label class="check" style="margin-top:14px;${validWebhook(S.capture.webhook) ? '' : 'display:none'}"><input type="checkbox" id="capDisc" ${S.capture.discordOn ? 'checked' : ''}> Also send to Discord</label>
    <div class="toolbar" style="margin-top:14px"><span class="spacer"></span><button class="ghost" id="capCancel">${existingShot ? 'Close' : 'Discard'}</button></div>`);
  $('#capCancel').onclick = closeModal;
  $$('#modalBox [data-t]').forEach(b => b.onclick = async () => {
    const id = b.dataset.t, disc = $('#capDisc')?.checked, t = S.trades.find(x => x.id === id); closeModal();
    const target = id === '__inbox' ? INBOX : id === '__prep' ? `session:${isoDate(new Date())}` : id;
    let shot = existingShot; if (shot) { shot.tradeId = target; await dbPut('shots', shot); } else shot = await storeShot(blob, target, '');
    if (id === '__prep') { const d = isoDate(new Date()), ses = sessionFor(d); ses.charts.push({ label: '', notes: '', shotId: shot.id }); await saveKV('sessions'); }
    toast(id === '__inbox' ? 'Saved to the capture inbox' : id === '__prep' ? "Added to today's prep" : `Attached to ${tradeLabel(t)}`);
    if (disc && id !== '__inbox') { const was = S.capture.discordOn; S.capture.discordOn = true; await maybeDiscord(blob, t, 'Chart', false); S.capture.discordOn = was; }
    render();
  });
}

/* ---------- live trade events (from the ATAS add-on, or the test buttons) ----------
   event: { type: 'entry' | 'trim' | 'exit', instrument, side: 'Long'|'Short', qty, price, time?: ISO string, account?, stop? } */
const seenEventIds = new Set();
async function onTradeEvent(ev) {
  if (ev.id != null) { const k = String(ev.id); if (seenEventIds.has(k) || S.trades.some(x => (x.fills || []).some(f => f.id === k))) return; seenEventIds.add(k); }
  let now = ev.time ? new Date(ev.time) : new Date(); if (isNaN(now)) now = new Date();
  const date = isoDate(now), time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const type = String(ev.type || '').toLowerCase(), qty = Math.abs(Number(ev.qty) || 1), price = num(ev.price);
  let t = S.trades.filter(x => x.open && rootSymbol(x.instrument) === rootSymbol(ev.instrument) && (!ev.account || !x.account || x.account === ev.account)).sort((a, b) => tradeTs(b).localeCompare(tradeTs(a)))[0];
  if (type === 'entry') {
    if (t) { // adding to an open position: blend the entry price
      const tot = t.qty + qty; t.entry = +((t.entry * t.qty + price * qty) / tot).toFixed(6); t.qty = tot; t.fills.push({ type: 'add', qty, price, time, id: ev.id != null ? String(ev.id) : undefined });
    } else t = { id: uid(), date, time, exitTime: '', instrument: ev.instrument, side: /short|sell/i.test(ev.side) ? 'Short' : 'Long', qty, entry: price, exit: null, stop: num(ev.stop), fees: 0, pnlOverride: null, setup: '', regime: '', tags: [], rulesFollowed: true, notes: '', account: ev.account || '', open: true, fills: [{ type: 'entry', qty, price, time, id: ev.id != null ? String(ev.id) : undefined }] };
  } else if (type === 'trim' || type === 'exit') {
    if (!t) return toast(`Got a ${type} for ${ev.instrument} but no open trade matches it`);
    t.fills.push({ type, qty, price, time, id: ev.id != null ? String(ev.id) : undefined });
    const outs = t.fills.filter(f => f.type === 'trim' || f.type === 'exit'), outQty = outs.reduce((a, f) => a + f.qty, 0);
    if (type === 'exit' || outQty >= t.qty) { t.exit = +(outs.reduce((a, f) => a + f.price * f.qty, 0) / outQty).toFixed(6); t.exitTime = time; t.open = false; }
  } else return;
  if (ev.fees != null) t.fees = (Number(t.fees) || 0) + Math.abs(Number(ev.fees) || 0);
  await dbPut('trades', t); if (!S.trades.includes(t)) S.trades.push(t);
  renderAll();
  const kind = type === 'entry' ? 'Entry' : type === 'trim' ? 'Trim' : 'Exit', want = { entry: S.capture.onEntry, trim: S.capture.onTrim, exit: S.capture.onExit }[type];
  toast(`${kind}: ${tradeLabel(t)}${type !== 'entry' ? ' → ' + price : ''}`);
  if (want && !ev.bridgeCapture) setTimeout(async () => { // when the ATAS add-on renders the chart itself, its picture arrives through onBridgeShot
    try { const blob = await grabChart(); await storeShot(blob, t.id, `${kind} · ${time} @ ${price}`); render(); await maybeDiscord(blob, t, kind, true); }
    catch (e) { toast(`Auto screenshot (${kind.toLowerCase()}) failed: ${e.message}`); }
  }, Math.max(0, Number(S.capture.delayMs) || 0));
  if (!t.open) { const sess = evalSession(S.trades.filter(x => sessionDay(x) === sessionDay(t))); if (S.risk.enabled && sess.status === 'Blocked') DESK?.notify('Risk Guard: stop trading', sess.reasons[0]); }
}

/* Chart picture rendered by the ATAS add-on (centred on the trade). Falls back to a window grab if the add-on could not render. */
async function onBridgeShot(m) {
  const kind = { entry: 'Entry', trim: 'Trim', exit: 'Exit' }[m.kind] || 'Chart'; let t = null;
  const find = () => S.trades.find(x => m.fillId && (x.fills || []).some(f => f.id && (f.id === m.fillId || f.id.startsWith(m.fillId + '#'))))
    || S.trades.filter(x => rootSymbol(x.instrument) === rootSymbol(m.instrument) && (!m.account || !x.account || x.account === m.account)).sort((a, b) => (b.open - a.open) || tradeTs(b).localeCompare(tradeTs(a)))[0];
  for (let i = 0; i < 10 && !(t = find()); i++) await new Promise(r => setTimeout(r, 200));
  let blob; try { blob = m.failed ? await grabChart() : await dataURLToBlob(m.dataURL); } catch (e) { return toast(`Auto screenshot (${kind.toLowerCase()}) failed: ${e.message}`); }
  const f = t && (t.fills || []).filter(x => x.id && m.fillId && (x.id === m.fillId || x.id.startsWith(m.fillId + '#'))).pop();
  await storeShot(blob, t ? t.id : INBOX, f ? `${kind} · ${f.time} @ ${f.price}` : kind); render();
  if (t) await maybeDiscord(blob, t, kind, true);
}

/* ---------- UI: settings card, inbox strip ---------- */
const _renderSettings = renderSettings;
renderSettings = function () {
  _renderSettings(); const c = S.capture;
  $('#view-settings').insertAdjacentHTML('afterbegin', `<div class="card" style="margin-bottom:16px"><h3>Chart screenshots<span class="hint">${DESK ? 'Desktop app: capture is on' : 'Browser mode: you pick the window each time. Automatic capture needs the desktop app.'}</span></h3>
    <div class="section-h" style="margin-top:0">Take a screenshot automatically at</div>
    <div class="chips"><label class="rule-ck" style="margin:0"><input type="checkbox" data-c="onEntry" ${c.onEntry ? 'checked' : ''}><span><b>Entry</b><div class="note">When a position opens</div></span></label>
      <label class="rule-ck" style="margin:0"><input type="checkbox" data-c="onTrim" ${c.onTrim ? 'checked' : ''}><span><b>Trim</b><div class="note">Each partial exit</div></span></label>
      <label class="rule-ck" style="margin:0"><input type="checkbox" data-c="onExit" ${c.onExit ? 'checked' : ''}><span><b>Exit</b><div class="note">When the position is closed</div></span></label></div>
    <div class="form mt">
      <label>Chart window title contains<input data-c="match" value="${esc(c.match)}"></label>
      <label>Capture hotkey<input data-c="hotkey" value="${esc(c.hotkey)}" placeholder="Control+Shift+S"></label>
      <label>Wait before capture (ms)<input type="number" data-c="delayMs" value="${esc(c.delayMs)}"></label>
      <label>&nbsp;<button class="ghost" id="capTest" type="button">Take a test capture</button></label>
    </div>
    <div class="section-h">Discord</div>
    <div class="form">
      <label class="wide">Webhook link (Discord channel → Edit channel → Integrations → Webhooks → Copy URL)<input data-c="webhook" type="password" value="${esc(c.webhook)}" placeholder="https://discord.com/api/webhooks/…"></label>
      <label>Send<select data-c="discordWhen"><option value="all" ${c.discordWhen === 'all' ? 'selected' : ''}>Every capture</option><option value="manual" ${c.discordWhen === 'manual' ? 'selected' : ''}>Only ones I take by hand</option></select></label>
      <label class="check"><input type="checkbox" data-c="discordOn" ${c.discordOn ? 'checked' : ''}> Post captures to Discord</label>
    </div>
    <div class="toolbar mt"><button id="capSave">Save</button><button class="ghost" id="discTest">Send a test message to Discord</button><span class="spacer"></span>
      <span class="note">Try the automation without ATAS:</span><button class="ghost sm" data-sim="entry">Simulate entry</button><button class="ghost sm" data-sim="trim">Simulate trim</button><button class="ghost sm" data-sim="exit">Simulate exit</button></div>
    <p class="note" style="margin-bottom:0">The capture grabs only the chart window, so the chart fills the picture. Entry, trim and exit captures fire when the app receives that event from ATAS${DESK ? ' (listening on this PC only)' : ''}.</p></div>`);
  const read = () => $$('#view-settings [data-c]').forEach(el => S.capture[el.dataset.c] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (num(el.value) ?? 0) : el.value.trim());
  $('#capSave').onclick = async () => { read(); if (S.capture.discordOn && !validWebhook(S.capture.webhook)) { S.capture.discordOn = false; toast('That is not a Discord webhook link, so Discord posting stays off'); } else toast('Capture settings saved'); await saveCaptureSettings(); renderSettings(); };
  $('#capTest').onclick = async () => { read(); await saveCaptureSettings(); captureFromApp(); };
  $('#discTest').onclick = async () => { read(); try { const c2 = document.createElement('canvas'); c2.width = 640; c2.height = 200; const x = c2.getContext('2d'); x.fillStyle = '#131824'; x.fillRect(0, 0, 640, 200); x.fillStyle = '#2fd39a'; x.font = 'bold 28px sans-serif'; x.fillText('Edge Ledger is connected', 40, 110);
      await postDiscord(await new Promise(r => c2.toBlob(r)), 'Test from Edge Ledger'); toast('Test sent. Check your Discord channel.'); } catch (e) { toast('Discord: ' + e.message); } };
  let simPx = 21450;
  $$('[data-sim]').forEach(b => b.onclick = () => { read(); const k = b.dataset.sim; onTradeEvent({ type: k, instrument: 'MNQZ6', side: 'Long', qty: k === 'entry' ? 2 : 1, price: k === 'entry' ? simPx : k === 'trim' ? simPx + 12 : simPx + 20, account: '' }); });
};
const _renderTrades = renderTrades;
renderTrades = function () {
  _renderTrades(); const inbox = S.shots.filter(s => s.tradeId === INBOX); if (!inbox.length) return;
  $('#view-trades').insertAdjacentHTML('afterbegin', `<div class="card" style="margin-bottom:16px"><h3>Capture inbox<span class="hint">${inbox.length} chart${inbox.length > 1 ? 's' : ''} waiting for a trade</span></h3><div class="inbox">${inbox.map(s => `<div class="thumb" data-in="${s.id}"><img src="${shotURL(s)}"><div class="cap">${new Date(s.createdAt).toLocaleString()}</div><button class="x danger" data-inx="${s.id}">×</button></div>`).join('')}</div></div>`);
  $$('[data-in]').forEach(el => el.onclick = e => { if (e.target.dataset.inx) return; const s = S.shots.find(x => x.id === el.dataset.in); pickTarget(s.blob, s); });
  $$('[data-inx]').forEach(b => b.onclick = async () => { await dbDel('shots', b.dataset.inx); S.shots = S.shots.filter(x => x.id !== b.dataset.inx); render(); });
};
$('#hdrCapture').onclick = captureFromApp;

/* ---------- app updates (desktop app only) ---------- */
let UPD = { status: 'unavailable', version: '' };
function updText(u) {
  return { idle: 'Not checked yet', checking: 'Checking for updates…', current: 'You have the latest version', downloading: `Downloading version ${u.next || ''} (${u.percent || 0}%)`,
    ready: `Version ${u.next} is ready. It installs when you restart the app.`, error: `Could not check for updates: ${u.error || 'unknown error'}`, unavailable: 'Updates are only available in the installed Windows app' }[u.status] || '';
}
function paintUpdate() {
  let chip = $('#updChip');
  if (UPD.status === 'ready') { if (!chip) { $('.side-risk').insertAdjacentHTML('beforebegin', `<button id="updChip" style="margin-top:auto;margin-bottom:10px">⟳ Restart to update</button>`); $('.side-risk').style.marginTop = '0'; chip = $('#updChip'); chip.onclick = () => DESK.updateInstall(); } chip.textContent = `⟳ Restart to update to ${UPD.next}`; }
  const box = $('#updBox'); if (box) box.innerHTML = `<div class="status-big" style="margin:0"><span class="badge ${UPD.status === 'error' ? 'bad' : UPD.status === 'ready' ? 'warn' : 'ok'}">Version ${esc(UPD.version || '?')}</span><span class="note">${esc(updText(UPD))}</span><span class="spacer" style="flex:1"></span>${UPD.status === 'ready' ? '<button id="updNow">Restart and update now</button>' : `<button class="ghost" id="updCheck" ${['checking', 'downloading', 'unavailable'].includes(UPD.status) ? 'disabled' : ''}>Check for updates</button>`}</div>`;
  if ($('#updNow')) $('#updNow').onclick = () => DESK.updateInstall(); if ($('#updCheck')) $('#updCheck').onclick = () => DESK.updateCheck();
}
const _renderSettings2 = renderSettings;
renderSettings = function () { _renderSettings2(); if (!DESK?.updateState) return; $('#view-settings').insertAdjacentHTML('afterbegin', `<div class="card" style="margin-bottom:16px"><h3>App updates<span class="hint">Checked every time the app opens</span></h3><div id="updBox"></div></div>`); paintUpdate(); };
if (DESK?.updateState) { DESK.onUpdateState(u => { const was = UPD.status; UPD = u; paintUpdate(); if (u.status === 'ready' && was !== 'ready') toast(`Update ${u.next} downloaded. Restart the app to install it.`); }); DESK.updateState().then(u => { UPD = u; paintUpdate(); }); }
if (DESK) { DESK.onHotkeyCapture(captureFromHotkey); DESK.onTradeEvent(onTradeEvent); DESK.onBridgeShot?.(onBridgeShot); document.body.classList.add('desktop'); }
init();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (!DESK && matchMedia('(max-width: 900px)').matches) $('#hdrCapture').style.display = 'none'; // phones add charts from the photo library inside a trade
