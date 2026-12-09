// Edge Ledger desktop shell: window, global capture hotkey, chart-window capture, Discord posting, local trade-event listener.
const { app, BrowserWindow, globalShortcut, desktopCapturer, ipcMain, screen, Notification, shell } = require('electron');
const path = require('path');
const http = require('http');
const fs = require('fs');
let autoUpdater = null; try { ({ autoUpdater } = require('electron-updater')); } catch { /* updater not bundled */ }

const EVENT_PORT = 47321; // listens on 127.0.0.1 only
let win, cfg = { hotkey: 'Control+Shift+S', match: 'ATAS', auto: { entry: true, trim: false, exit: true } }, registered = null;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 960, minWidth: 1000, minHeight: 640, backgroundColor: '#0a0d13', title: 'Edge Ledger', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  win.loadFile(path.join(__dirname, 'web', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) e.preventDefault(); });
}

async function captureChart(match) {
  const d = screen.getPrimaryDisplay(), sf = d.scaleFactor || 1;
  const size = { width: Math.round(d.size.width * sf), height: Math.round(d.size.height * sf) };
  const m = String(match || '').toLowerCase().trim();
  const wins = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: size, fetchWindowIcons: false });
  let cands = wins.filter(s => s.name !== 'Edge Ledger' && !s.thumbnail.isEmpty() && (!m || s.name.toLowerCase().includes(m)));
  // prefer a window that looks like a chart, then the largest one
  cands.sort((a, b) => (/chart/i.test(b.name) - /chart/i.test(a.name)) || (b.thumbnail.getSize().width * b.thumbnail.getSize().height - a.thumbnail.getSize().width * a.thumbnail.getSize().height));
  if (cands[0]) return { dataURL: cands[0].thumbnail.toDataURL(), name: cands[0].name };
  const scr = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  const s = scr.find(x => String(x.display_id) === String(d.id)) || scr[0];
  if (s && !s.thumbnail.isEmpty()) return { dataURL: s.thumbnail.toDataURL(), name: 'Full screen (no window matched "' + match + '")' };
  return { error: 'Nothing to capture. Is the chart window open and not minimised?' };
}

function registerHotkey(accel) {
  if (registered) { globalShortcut.unregister(registered); registered = null; }
  if (!accel) return true;
  try {
    const ok = globalShortcut.register(accel, async () => { const r = await captureChart(cfg.match); if (r.dataURL && win) win.webContents.send('hotkey-capture', r.dataURL); });
    if (ok) registered = accel; return ok;
  } catch { return false; }
}

ipcMain.handle('configure', (_e, c) => { cfg = { ...cfg, ...c }; return { hotkeyOk: registerHotkey(cfg.hotkey) }; });
ipcMain.handle('capture', (_e, match) => captureChart(match || cfg.match));
ipcMain.handle('notify', (_e, title, body) => { if (Notification.isSupported()) new Notification({ title: String(title), body: String(body || '') }).show(); });
ipcMain.handle('discord', async (_e, url, dataURL, text) => {
  try {
    if (!/^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(String(url))) return { ok: false, error: 'Not a Discord webhook link' };
    const buf = Buffer.from(String(dataURL).split(',')[1], 'base64');
    const fd = new FormData(); fd.append('payload_json', JSON.stringify({ content: String(text || '').slice(0, 1800) })); fd.append('files[0]', new Blob([buf], { type: 'image/png' }), 'chart.png');
    const r = await fetch(url, { method: 'POST', body: fd });
    return r.ok ? { ok: true } : { ok: false, error: 'Discord answered ' + r.status };
  } catch (e) { return { ok: false, error: e.message }; }
});

// Local listener for the ATAS add-on (127.0.0.1 only).
//   POST /event  JSON {type: entry|trim|exit, instrument, side, qty, price, time, account, fees?, id?, canCapture?}
//        -> {ok, capture}: capture=true asks the add-on to render the chart and send it to /shot
//   POST /shot?kind=entry|trim|exit&instrument=..&account=..&fillId=..[&failed=1]   body: PNG bytes (empty when failed=1)
function startEventServer() {
  const srv = http.createServer((req, res) => {
    const done = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/ping') return done(200, { ok: true, app: 'edge-ledger', version: app.getVersion(), auto: cfg.auto });
    if (req.method !== 'POST' || !['/event', '/shot'].includes(url.pathname)) return done(404, { ok: false });
    const limit = url.pathname === '/shot' ? 40e6 : 1e5; const chunks = []; let size = 0, killed = false;
    req.on('data', c => { size += c.length; if (size > limit) { killed = true; req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (killed) return; const body = Buffer.concat(chunks);
      if (url.pathname === '/event') {
        try {
          const ev = JSON.parse(body.toString('utf8')), type = String(ev.type).toLowerCase();
          if (!['entry', 'trim', 'exit'].includes(type)) return done(400, { ok: false, error: 'type must be entry, trim or exit' });
          const capture = !!(ev.canCapture && cfg.auto && cfg.auto[type]); ev.bridgeCapture = capture;
          if (win && !win.isDestroyed()) win.webContents.send('trade-event', ev);
          done(200, { ok: true, capture });
        } catch { done(400, { ok: false, error: 'bad JSON' }); }
      } else {
        const q = k => url.searchParams.get(k) || '', failed = q('failed') === '1';
        const isPng = body.length > 8 && body[0] === 0x89 && body[1] === 0x50 && body[2] === 0x4e && body[3] === 0x47;
        if (!failed && !isPng) return done(400, { ok: false, error: 'body must be a PNG image' });
        if (win && !win.isDestroyed()) win.webContents.send('bridge-shot', { kind: q('kind').toLowerCase(), instrument: q('instrument'), account: q('account'), fillId: q('fillId'), failed, dataURL: failed ? null : 'data:image/png;base64,' + body.toString('base64') });
        done(200, { ok: true });
      }
    });
  });
  srv.on('error', () => {}); srv.listen(EVENT_PORT, '127.0.0.1');
}

// ---- RiskGuard control link: talks to the user's own RiskGuard add-on inside ATAS X (127.0.0.1 only).
// The add-on writes %APPDATA%\Risk Guard\control-link.json = {port, token} when its "Control link" setting is on.
// Every rule change goes through the add-on's own lock and change-window checks; this app cannot bypass them.
function rgLinkFile() { return process.env.EDGE_LEDGER_RG_LINK || path.join(app.getPath('appData'), 'Risk Guard', 'control-link.json'); }
function rgLink() {
  try {
    const j = JSON.parse(fs.readFileSync(rgLinkFile(), 'utf8').replace(/^﻿/, '')), port = Number(j.port), token = String(j.token || '');
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
    return { port, token };
  } catch { return null; }
}
function rgCall(method, pathname, body) {
  return new Promise(resolve => {
    const link = rgLink(); if (!link) return resolve({ linked: false, reason: 'nofile' });
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: link.port, path: pathname, method, timeout: 8000,
      headers: { 'X-RiskGuard-Token': link.token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, res => {
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > 4e6) req.destroy(); else chunks.push(c); });
      res.on('end', () => {
        if (res.statusCode === 401) return resolve({ linked: false, reason: 'auth' });
        try { resolve({ linked: true, http: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch { resolve({ linked: false, reason: 'badreply' }); }
      });
    });
    req.on('timeout', () => req.destroy()); req.on('error', () => resolve({ linked: false, reason: 'offline' }));
    if (data) req.write(data); req.end();
  });
}
ipcMain.handle('rg', async (_e, op, payload) => {
  if (op === 'ping') return rgCall('GET', '/ping');
  if (op === 'status') return rgCall('GET', '/status');
  if (op === 'schema') return rgCall('GET', '/schema');
  if (op === 'rules') {
    const account = String(payload?.account || ''), changes = payload?.changes;
    if (!account || !changes || typeof changes !== 'object' || Array.isArray(changes)) return { linked: true, http: 400, data: { ok: false, refusal: 'BadValue', message: 'Nothing to change.' } };
    return rgCall('POST', '/rules', { account, changes });
  }
  return { linked: false, reason: 'badop' };
});

// ---- updates: check on every start, download in the background, install when the app is closed or on "Restart now"
let updState = { status: 'idle', version: app.getVersion(), next: null, error: null, percent: 0 };
function setUpd(p) { updState = { ...updState, ...p }; if (win && !win.isDestroyed()) win.webContents.send('update-state', updState); }
function initUpdater() {
  if (!autoUpdater || !app.isPackaged) { setUpd({ status: 'unavailable' }); return; }
  autoUpdater.autoDownload = true; autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => setUpd({ status: 'checking', error: null }));
  autoUpdater.on('update-available', i => setUpd({ status: 'downloading', next: i.version, percent: 0 }));
  autoUpdater.on('update-not-available', () => setUpd({ status: 'current' }));
  autoUpdater.on('download-progress', p => setUpd({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', i => setUpd({ status: 'ready', next: i.version }));
  autoUpdater.on('error', e => setUpd({ status: 'error', error: String(e && e.message || e).split('\n')[0].slice(0, 200) }));
  checkUpdates();
}
function checkUpdates() { if (!autoUpdater || !app.isPackaged) return updState; autoUpdater.checkForUpdates().catch(e => setUpd({ status: 'error', error: String(e.message).split('\n')[0].slice(0, 200) })); return updState; }
ipcMain.handle('update-state', () => updState);
ipcMain.handle('update-check', () => checkUpdates());
ipcMain.handle('update-install', () => { if (updState.status === 'ready') autoUpdater.quitAndInstall(true, true); });

app.whenReady().then(() => { createWindow(); startEventServer(); win.webContents.once('did-finish-load', initUpdater); });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
