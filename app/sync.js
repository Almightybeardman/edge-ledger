/* Edge Ledger: optional online sync through the user's own Supabase project (PC and phone share trades and screenshots).
   Uses only the Project URL and the publishable key. Rows are protected by row level security: each signed-in user sees only their own.
   Data model: table el_items (kind trade|shot|kv, id, data, deleted, updated_at) and private bucket "edge-ledger" for images. */
const SYNC_TABLE = 'el_items', SYNC_BUCKET = 'edge-ledger', SYNC_KV = ['settings', 'risk', 'sessions', 'accounts', 'rules', 'ruleChecks'];
const SYNC_PHONE_URL = 'https://almightybeardman.github.io/edge-ledger/';
const sls = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } } };
var SYNC = { cfg: sls.get('el-sync', {}), dirty: sls.get('el-sync-dirty', {}), up: new Set(sls.get('el-sync-up', [])), shotq: sls.get('el-sync-shotq', []), seq: Date.now(), running: false, again: false, timer: null, error: '', note: '' };
const syncSave = () => sls.set('el-sync', SYNC.cfg);
const syncSignedIn = () => !!(SYNC.cfg.url && SYNC.cfg.key && SYNC.cfg.session);
const rawPut = (s, v, k) => tx(s, 'readwrite', st => k === undefined ? st.put(v) : st.put(v, k));
const rawDel = (s, k) => tx(s, 'readwrite', st => st.delete(k));

/* ---------- local change tracking ---------- */
function syncMark(kind, id, del) { if (id == null) return; SYNC.dirty[kind + ':' + id] = (del ? -1 : 1) * (++SYNC.seq); sls.set('el-sync-dirty', SYNC.dirty); syncSoon(4000); }
window.onDbWrite = (store, key, del) => {
  if (!syncSignedIn()) return;
  if (store === 'trades') syncMark('trade', key, del); else if (store === 'shots') syncMark('shot', key, del); else if (store === 'kv' && SYNC_KV.includes(key) && !del) syncMark('kv', key, false);
};
// "Delete everything on this device" must not delete the cloud copy: forget what was queued and download again next time.
window.onDbClear = () => { SYNC.dirty = {}; SYNC.shotq = []; SYNC.up = new Set(); sls.set('el-sync-dirty', {}); sls.set('el-sync-shotq', []); sls.set('el-sync-up', []); if (SYNC.cfg.init) { SYNC.cfg.init = false; SYNC.cfg.cursor = null; syncSave(); } };

/* ---------- http ---------- */
function syncKeyProblem(k) {
  if (/^sb_secret_/i.test(k)) return 'That is the secret key. Use the publishable key instead and never paste the secret key anywhere.';
  if (k.split('.').length === 3) { try { if (JSON.parse(atob(k.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role === 'service_role') return 'That is the service role key. Use the publishable (or anon) key instead.'; } catch { /* not a JWT */ } }
  return k.length < 20 ? 'That key looks too short.' : '';
}
function syncCleanUrl(u) { u = String(u || '').trim().replace(/\/+$/, ''); return /^https:\/\/[a-z0-9.-]+$/i.test(u) || /^http:\/\/127\.0\.0\.1:\d+$/.test(u) ? u : ''; }
async function syncToken() {
  const s = SYNC.cfg.session; if (!s) throw new Error('Not signed in');
  if (s.expires_at - Date.now() / 1000 > 90) return;
  try { syncSetSession(await sapi('POST', '/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: s.refresh_token }, auth: false })); }
  catch (e) { if (e.status >= 400 && e.status < 500) { SYNC.cfg.session = null; syncSave(); throw new Error('Your sign-in expired. Sign in again in Settings.'); } throw e; }
}
function syncSetSession(j) { if (!j || !j.access_token) throw new Error('Sign-in did not return a session'); SYNC.cfg.session = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Math.floor(Date.now() / 1000) + (j.expires_in || 3600), user_id: j.user?.id || SYNC.cfg.session?.user_id }; syncSave(); }
async function sapi(method, path, { body, headers, raw, auth = true } = {}) {
  const c = SYNC.cfg; if (auth) await syncToken();
  const h = { apikey: c.key, ...(auth ? { Authorization: 'Bearer ' + c.session.access_token } : {}), ...headers }; let b = body;
  if (body != null && !(body instanceof Blob)) { b = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  let r; try { r = await fetch(c.url + path, { method, headers: h, body: b }); } catch { const e = new Error('No connection to the sync server'); e.offline = true; throw e; }
  if (!r.ok) { let m = ''; try { const j = await r.json(); m = j.msg || j.message || j.error_description || j.error || ''; } catch { /* no body */ } const e = new Error(String(m || `Server answered ${r.status}`)); e.status = r.status; throw e; }
  if (raw) return r; const t = await r.text(); return t ? JSON.parse(t) : null;
}
const syncPath = id => `/storage/v1/object/${SYNC_BUCKET}/${SYNC.cfg.session.user_id}/${encodeURIComponent(id)}`;

/* ---------- push ---------- */
async function syncPush() {
  const keys = Object.keys(SYNC.dirty); if (!keys.length) return 0; const out = [];
  for (const dk of keys) {
    const i = dk.indexOf(':'), kind = dk.slice(0, i), id = dk.slice(i + 1), flag = SYNC.dirty[dk];
    if (flag < 0) { if (kind === 'shot') { try { await sapi('DELETE', syncPath(id), { raw: true }); } catch { /* already gone */ } SYNC.up.delete(id); } out.push({ dk, flag, row: { kind, id, data: null, deleted: true } }); continue; }
    if (kind === 'trade') { const t = await dbGet('trades', id); if (t) out.push({ dk, flag, row: { kind, id, data: t, deleted: false } }); else out.push({ dk, flag }); }
    else if (kind === 'kv') { const v = await dbGet('kv', id); if (v !== undefined) out.push({ dk, flag, row: { kind, id, data: v, deleted: false } }); else out.push({ dk, flag }); }
    else if (kind === 'shot') {
      const s = await dbGet('shots', id); if (!s || !s.blob) { out.push({ dk, flag }); continue; }
      if (!SYNC.up.has(id)) { await sapi('POST', syncPath(id), { body: s.blob, headers: { 'Content-Type': s.blob.type || 'image/png', 'x-upsert': 'true' }, raw: true }); SYNC.up.add(id); sls.set('el-sync-up', [...SYNC.up]); }
      const { blob, ...meta } = s; out.push({ dk, flag, row: { kind, id, data: { ...meta, type: blob.type || 'image/png', size: blob.size }, deleted: false } });
    }
  }
  const rows = out.filter(o => o.row);
  for (let i = 0; i < rows.length; i += 100) await sapi('POST', `/rest/v1/${SYNC_TABLE}?on_conflict=user_id,kind,id`, { body: rows.slice(i, i + 100).map(o => ({ user_id: SYNC.cfg.session.user_id, ...o.row })), headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, raw: true });
  for (const o of out) if (SYNC.dirty[o.dk] === o.flag) delete SYNC.dirty[o.dk];
  sls.set('el-sync-dirty', SYNC.dirty); return rows.length;
}

/* ---------- pull ---------- */
async function syncApply(r, force) {
  const dk = r.kind + ':' + r.id; if (!force && dk in SYNC.dirty) return false;
  if (r.kind === 'trade') { if (r.deleted) await rawDel('trades', r.id); else if (r.data) await rawPut('trades', r.data); }
  else if (r.kind === 'kv') { if (!r.deleted && SYNC_KV.includes(r.id) && r.data != null) await rawPut('kv', r.data, r.id); else return false; }
  else if (r.kind === 'shot') {
    if (r.deleted) { await rawDel('shots', r.id); SYNC.shotq = SYNC.shotq.filter(m => m.id !== r.id); }
    else if (r.data) {
      const have = await dbGet('shots', r.id), { type, size, ...meta } = r.data;
      if (have && have.blob) { await rawPut('shots', { ...meta, blob: have.blob }); SYNC.up.add(r.id); }
      else { SYNC.shotq = SYNC.shotq.filter(m => m.id !== r.id); SYNC.shotq.push({ ...r.data, tries: 0 }); }
    }
    sls.set('el-sync-shotq', SYNC.shotq);
  } else return false;
  return true;
}
async function syncPull(first) {
  const cursor = first ? null : SYNC.cfg.cursor, seen = new Set(); let off = 0, last = cursor, n = 0;
  for (;;) {
    const rows = await sapi('GET', `/rest/v1/${SYNC_TABLE}?select=kind,id,data,deleted,updated_at${cursor ? '&updated_at=gt.' + encodeURIComponent(cursor) : ''}&order=updated_at.asc,kind.asc,id.asc&limit=500&offset=${off}`);
    for (const r of rows) { seen.add(r.kind + ':' + r.id); if (await syncApply(r, first)) n++; last = r.updated_at; }
    if (rows.length < 500) break; off += 500;
  }
  if (last) { SYNC.cfg.cursor = last; syncSave(); } sls.set('el-sync-up', [...SYNC.up]);
  return { n, seen };
}
async function syncShots() {
  let got = 0;
  while (SYNC.shotq.length && syncSignedIn()) {
    const m = SYNC.shotq[0], { type, size, tries, ...meta } = m; let blob = null;
    try { blob = await (await sapi('GET', `/storage/v1/object/authenticated/${SYNC_BUCKET}/${SYNC.cfg.session.user_id}/${encodeURIComponent(m.id)}`, { raw: true })).blob(); }
    catch (e) { if (e.offline) break; m.tries = (tries || 0) + 1; SYNC.shotq.shift(); if (m.tries < 5) SYNC.shotq.push(m); sls.set('el-sync-shotq', SYNC.shotq); if (SYNC.shotq.every(x => x.tries)) break; continue; }
    if (type && blob.type !== type) blob = blob.slice(0, blob.size, type);
    const rec = { ...meta, blob }; await rawPut('shots', rec); const i = S.shots.findIndex(x => x.id === rec.id); if (i >= 0) S.shots[i] = rec; else S.shots.push(rec);
    SYNC.up.add(rec.id); SYNC.shotq.shift(); sls.set('el-sync-shotq', SYNC.shotq); sls.set('el-sync-up', [...SYNC.up]);
    if (++got % 5 === 0) syncRefresh(false);
  }
  return got;
}

/* ---------- run ---------- */
function syncSoon(ms) { if (!syncSignedIn()) return; clearTimeout(SYNC.timer); SYNC.timer = setTimeout(() => syncNow(false), ms); }
async function syncRefresh(reload) {
  const busy = !$('#modal').classList.contains('hidden') || !$('#viewer').classList.contains('hidden') || document.activeElement?.matches?.('input,textarea,select');
  if (busy) { SYNC.pendingReload = SYNC.pendingReload || reload; clearTimeout(SYNC.rt); SYNC.rt = setTimeout(() => syncRefresh(SYNC.pendingReload), 3000); return; }
  if (reload || SYNC.pendingReload) await loadState(); SYNC.pendingReload = false; renderAll();
}
async function syncNow(manual) {
  if (!syncSignedIn()) return; if (SYNC.running) { SYNC.again = true; return; }
  SYNC.running = true; SYNC.error = ''; syncPaint();
  try {
    let pulled = 0, pushed = 0;
    if (!SYNC.cfg.init) {
      // first sync on this device: take the cloud copy, then upload whatever only exists here
      const r = await syncPull(true); pulled = r.n; const [tr, sh] = await Promise.all([dbAll('trades'), dbAll('shots')]);
      for (const t of tr) if (!r.seen.has('trade:' + t.id)) SYNC.dirty['trade:' + t.id] = ++SYNC.seq;
      for (const s of sh) if (!r.seen.has('shot:' + s.id)) SYNC.dirty['shot:' + s.id] = ++SYNC.seq;
      for (const k of SYNC_KV) if (!r.seen.has('kv:' + k) && await dbGet('kv', k) !== undefined) SYNC.dirty['kv:' + k] = ++SYNC.seq;
      sls.set('el-sync-dirty', SYNC.dirty); pushed = await syncPush(); SYNC.cfg.init = true; syncSave();
    } else { pushed = await syncPush(); pulled = (await syncPull(false)).n; }
    if (pulled) await syncRefresh(true);
    const shots = await syncShots(); if (shots) await syncRefresh(false);
    SYNC.cfg.last = Date.now(); syncSave(); SYNC.note = `${pushed} sent, ${pulled + shots} received`;
    if (manual) toast(`Sync done: ${SYNC.note}`);
  } catch (e) { SYNC.error = e.message || String(e); if (manual) toast('Sync failed: ' + SYNC.error); }
  SYNC.running = false; syncPaint();
  if (SYNC.again) { SYNC.again = false; syncSoon(1500); }
}
function syncStart() {
  // phone setup link: .../#sync=<base64 of {"u":url,"k":publishable key}>
  const m = location.hash.match(/^#sync=([A-Za-z0-9_-]+)$/);
  if (m) { try { const j = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))), u = syncCleanUrl(j.u), k = String(j.k || ''); if (u && !syncKeyProblem(k) && !syncSignedIn()) { SYNC.cfg = { url: u, key: k }; syncSave(); toast('Sync is set up. Sign in under Settings.'); show('settings'); } } catch { /* ignore a bad link */ } history.replaceState(null, '', location.pathname); }
  if (!syncSignedIn()) return; syncNow(false);
  setInterval(() => { if (!document.hidden) syncNow(false); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncSoon(800); });
  window.addEventListener('online', () => syncSoon(800));
}

/* ---------- settings card ---------- */
const SYNC_SQL_URL = 'https://github.com/Almightybeardman/edge-ledger/blob/main/supabase-setup.sql';
function syncCard() {
  const c = SYNC.cfg, pending = Object.keys(SYNC.dirty).length, q = SYNC.shotq.length;
  if (!c.url || !c.key) return `<p class="note">Keep the same trades and screenshots on this PC and your iPhone. It uses your own free Supabase project, so the data stays in your account.</p>
    <div class="form"><label class="wide">Project URL<input id="syUrl" placeholder="https://xxxxxxxx.supabase.co" autocomplete="off"></label><label class="wide">Publishable key<input id="syKey" placeholder="sb_publishable_…" autocomplete="off"></label></div>
    <div class="toolbar" style="margin:12px 0 0"><button id="sySaveCfg">Save</button><a class="note" href="${SYNC_SQL_URL}" target="_blank" rel="noopener" style="color:var(--accent2)">One-time setup script for Supabase</a></div>
    <p class="note" style="margin-top:10px">Never paste the secret key here. Only the Project URL and the publishable key are needed.</p>`;
  if (!c.session) return `<p class="note">Connected to <b>${esc(c.url.replace(/^https?:\/\//, ''))}</b>. Sign in with the same email and password on every device.</p>
    <div class="form"><label class="wide">Email<input id="syEmail" type="email" value="${esc(c.email || '')}" autocomplete="username"></label><label class="wide">Password<input id="syPass" type="password" autocomplete="current-password"></label></div>
    <div class="toolbar" style="margin:12px 0 0"><button id="syIn">Sign in</button><button class="ghost" id="syUp">Create account</button><span class="spacer"></span><button class="ghost" id="syForget">Use a different project</button></div>
    ${SYNC.error ? `<p class="note" style="color:var(--bad);margin-top:10px">${esc(SYNC.error)}</p>` : ''}`;
  const state = SYNC.running ? ['warn', 'Syncing…'] : SYNC.error ? ['bad', 'Sync problem'] : ['ok', 'In sync'];
  return `<div class="status-big" style="margin:0 0 10px"><span class="badge ${state[0]}">${state[1]}</span><span class="note">${esc(c.email || '')} · ${c.last ? 'last synced ' + new Date(c.last).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'not synced yet'}${pending ? ` · ${pending} change${pending > 1 ? 's' : ''} waiting` : ''}${q ? ` · ${q} screenshot${q > 1 ? 's' : ''} still downloading` : ''}</span></div>
    ${SYNC.error ? `<p class="note" style="color:var(--bad)">${esc(SYNC.error)}</p>` : ''}
    <div class="toolbar" style="margin:0"><button id="syNow" ${SYNC.running ? 'disabled' : ''}>Sync now</button><button class="ghost" id="syPhone">Copy phone setup link</button><button class="ghost" id="syRedo">Download everything again</button><span class="spacer"></span><button class="ghost" id="syOut">Sign out</button></div>
    <p class="note" style="margin-top:10px">On your iPhone, open the phone setup link in Safari, then Share and Add to Home Screen. Chart capture settings and the Discord link stay on this PC only.</p>`;
}
function syncPaint() {
  const box = $('#syncBox'); if (!box) return; if (box.contains(document.activeElement) && document.activeElement.matches('input')) return;
  box.innerHTML = syncCard(); const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('#sySaveCfg', () => { const u = syncCleanUrl($('#syUrl').value), k = $('#syKey').value.trim(), bad = syncKeyProblem(k); if (!u) return toast('The Project URL should look like https://xxxx.supabase.co'); if (bad) return toast(bad); SYNC.cfg = { url: u, key: k }; syncSave(); syncPaint(); });
  const auth = async up => {
    const email = $('#syEmail').value.trim(), password = $('#syPass').value; if (!email || password.length < 6) return toast('Enter your email and a password of at least 6 characters');
    SYNC.cfg.email = email; SYNC.error = '';
    try {
      const j = await sapi('POST', up ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password', { body: { email, password }, auth: false });
      if (!j || !j.access_token) { syncSave(); SYNC.error = 'Account created. Open the confirmation email from Supabase, click the link, then press Sign in here.'; return syncPaint(); }
      syncSetSession(j); SYNC.cfg.init = false; SYNC.cfg.cursor = null; syncSave(); syncPaint(); syncStart();
    } catch (e) { SYNC.error = /invalid login|credentials/i.test(e.message) ? 'Wrong email or password.' : e.message; syncSave(); syncPaint(); }
  };
  on('#syIn', () => auth(false)); on('#syUp', () => auth(true));
  on('#syForget', () => { SYNC.cfg = {}; SYNC.error = ''; syncSave(); syncPaint(); });
  on('#syNow', () => syncNow(true));
  on('#syRedo', () => { SYNC.cfg.cursor = null; syncSave(); syncNow(true); });
  on('#syOut', () => { if (!confirm('Sign out of sync on this device? Your data stays here and in the cloud.')) return; SYNC.cfg.session = null; SYNC.cfg.init = false; SYNC.cfg.cursor = null; SYNC.dirty = {}; sls.set('el-sync-dirty', {}); syncSave(); syncPaint(); });
  on('#syPhone', () => { const link = SYNC_PHONE_URL + '#sync=' + btoa(JSON.stringify({ u: SYNC.cfg.url, k: SYNC.cfg.key })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); (navigator.clipboard?.writeText(link) || Promise.reject()).then(() => toast('Link copied. Send it to your phone and open it in Safari.'), () => prompt('Copy this link and open it on your phone:', link)); });
}
const _syncRenderSettings = renderSettings;
renderSettings = function () { _syncRenderSettings(); $('#view-settings').insertAdjacentHTML('afterbegin', `<div class="card" style="margin-bottom:16px"><h3>Sync between devices<span class="hint">PC and iPhone</span></h3><div id="syncBox"></div></div>`); syncPaint(); };
