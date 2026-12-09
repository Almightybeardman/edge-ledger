// Edge Ledger desktop shell: window, global capture hotkey, chart-window capture, Discord posting, local trade-event listener.
const { app, BrowserWindow, globalShortcut, desktopCapturer, ipcMain, screen, Notification, shell } = require('electron');
const path = require('path');
const http = require('http');
let autoUpdater = null; try { ({ autoUpdater } = require('electron-updater')); } catch { /* updater not bundled */ }

const EVENT_PORT = 47321; // listens on 127.0.0.1 only
let win, cfg = { hotkey: 'Control+Shift+S', match: 'ATAS' }, registered = null;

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

// Trade events from the ATAS add-on: POST http://127.0.0.1:47321/event  {type, instrument, side, qty, price, time, account}
function startEventServer() {
  const srv = http.createServer((req, res) => {
    const done = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET' && req.url === '/ping') return done(200, { ok: true, app: 'edge-ledger' });
    if (req.method !== 'POST' || req.url !== '/event') return done(404, { ok: false });
    let body = ''; req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => { try { const ev = JSON.parse(body); if (!['entry', 'trim', 'exit'].includes(String(ev.type).toLowerCase())) return done(400, { ok: false, error: 'type must be entry, trim or exit' });
      if (win) win.webContents.send('trade-event', ev); done(200, { ok: true }); } catch { done(400, { ok: false, error: 'bad JSON' }); } });
  });
  srv.on('error', () => {}); srv.listen(EVENT_PORT, '127.0.0.1');
}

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
