/* LIBRIA – Synchronisation über die eigene Dropbox (App-Ordner „Apps/LIBRIA“)
 *
 * In der Dropbox liegen:
 *   /library.json            Bücherliste mit Lesestand (+ gelöschte Bücher)
 *   /words.json              Wörter und Glossar (+ gelöschte Einträge)
 *   /books/<id>.json         aufbereiteter Text eines Buches
 *   /books/<id>.pdf          Original-PDF (für die Originalansicht)
 *
 * Abgleich: Für jeden Eintrag gewinnt der neuere Stand. Nichts davon geht an einen anderen Server.
 */
'use strict';

const Sync = (() => {
  const AUTH_URL = 'https://www.dropbox.com/oauth2/authorize';
  const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token';
  const API = 'https://api.dropboxapi.com/2/';
  const CONTENT = 'https://content.dropboxapi.com/2/';

  let token = null;           // { access, refresh, exp }
  let running = false, again = false, timer = null;
  let status = { state: 'off', text: '', at: 0 };
  const listeners = [];

  /* ---------------- Hilfen ---------------- */

  function setStatus(state, text) {
    status = { state, text, at: Date.now() };
    listeners.forEach(f => { try { f(status); } catch (e) { /* egal */ } });
  }

  const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  function redirectUri() { return location.origin + location.pathname; }

  async function sha256Hex(buf) {
    const h = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /* ---------------- Anmeldung (OAuth mit PKCE, ohne Geheimnis) ---------------- */

  async function connect() {
    const key = (Settings.get('dbxKey') || '').trim();
    if (!key) throw new Error('Bitte zuerst den Dropbox-App-Key eintragen.');
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const state = b64url(crypto.getRandomValues(new Uint8Array(12)));
    try { localStorage.setItem('libria.pkce', JSON.stringify({ verifier, state })); } catch (e) { /* ignorieren */ }
    const url = AUTH_URL + '?client_id=' + encodeURIComponent(key) +
      '&response_type=code&token_access_type=offline&code_challenge_method=S256' +
      '&code_challenge=' + challenge + '&state=' + state +
      '&redirect_uri=' + encodeURIComponent(redirectUri());
    location.href = url;
  }

  /** Nach der Rückkehr von Dropbox: Code gegen Schlüssel tauschen. */
  async function handleRedirect() {
    const q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return false;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem('libria.pkce') || 'null'); localStorage.removeItem('libria.pkce'); } catch (e) { /* egal */ }
    history.replaceState(null, '', redirectUri());
    if (q.has('error')) { setStatus('error', 'Dropbox-Anmeldung abgebrochen.'); return true; }
    if (!saved || saved.state !== q.get('state')) { setStatus('error', 'Dropbox-Anmeldung ungültig, bitte erneut verbinden.'); return true; }
    const body = new URLSearchParams({
      code: q.get('code'), grant_type: 'authorization_code', client_id: Settings.get('dbxKey').trim(),
      code_verifier: saved.verifier, redirect_uri: redirectUri()
    });
    const res = await fetch(TOKEN_URL, { method: 'POST', body });
    if (!res.ok) { setStatus('error', 'Dropbox-Anmeldung fehlgeschlagen (' + res.status + ').'); return true; }
    const js = await res.json();
    token = { access: js.access_token, refresh: js.refresh_token, exp: Date.now() + (js.expires_in - 60) * 1000 };
    await DB.setMeta('dropbox', token);
    setStatus('ok', 'Mit Dropbox verbunden.');
    return true;
  }

  async function accessToken() {
    if (!token) token = await DB.getMeta('dropbox', null);
    if (!token) throw new Error('Nicht mit Dropbox verbunden.');
    if (Date.now() < token.exp) return token.access;
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token.refresh, client_id: Settings.get('dbxKey').trim() });
    const res = await fetch(TOKEN_URL, { method: 'POST', body });
    if (res.status === 400 || res.status === 401) {
      await DB.setMeta('dropbox', null); token = null;
      throw new Error('Dropbox-Zugang abgelaufen oder widerrufen – bitte neu verbinden.');
    }
    if (!res.ok) throw new Error('Dropbox nicht erreichbar (' + res.status + ').');
    const js = await res.json();
    token.access = js.access_token;
    token.exp = Date.now() + (js.expires_in - 60) * 1000;
    await DB.setMeta('dropbox', token);
    return token.access;
  }

  async function disconnect() {
    try {
      const t = await accessToken();
      await fetch(API + 'auth/token/revoke', { method: 'POST', headers: { Authorization: 'Bearer ' + t } });
    } catch (e) { /* trotzdem lokal trennen */ }
    token = null;
    await DB.setMeta('dropbox', null);
    setStatus('off', '');
  }

  async function connected() {
    if (!token) token = await DB.getMeta('dropbox', null);
    return !!token;
  }

  /* ---------------- Dropbox-Aufrufe ---------------- */

  async function call(url, opts, retry = true) {
    const t = await accessToken();
    opts.headers = Object.assign({}, opts.headers, { Authorization: 'Bearer ' + t });
    const res = await fetch(url, opts);
    if (res.status === 401 && retry) { token.exp = 0; return call(url, opts, false); }
    if (res.status === 429 && retry) { await new Promise(r => setTimeout(r, 3000)); return call(url, opts, false); }
    return res;
  }

  /** Verständliche Fehlermeldung aus der Dropbox-Antwort. */
  async function failure(what, res) {
    let detail = '';
    try { detail = (await res.text()).replace(/\s+/g, ' ').slice(0, 300); } catch (e) { /* egal */ }
    if (/scope|permission|not permitted/i.test(detail)) {
      return new Error('Der Dropbox-App fehlen Berechtigungen. Bitte in der Dropbox-Entwicklerkonsole unter „Permissions“ files.content.read und files.content.write anhaken, „Submit“ klicken und danach hier „Trennen“ und neu verbinden.');
    }
    return new Error(what + ' fehlgeschlagen (' + res.status + ')' + (detail ? ': ' + detail : ''));
  }

  async function download(path) {
    const res = await call(CONTENT + 'files/download', { method: 'POST', headers: { 'Dropbox-API-Arg': JSON.stringify({ path }) } });
    if (res.status === 409) return null;   // gibt es (noch) nicht
    if (!res.ok) throw await failure('Download', res);
    return res;
  }

  async function upload(path, data) {
    const res = await call(CONTENT + 'files/upload', {
      method: 'POST',
      headers: { 'Dropbox-API-Arg': JSON.stringify({ path, mode: 'overwrite', mute: true }), 'Content-Type': 'application/octet-stream' },
      body: data
    });
    if (res.status === 507) throw new Error('Dropbox ist voll.');
    if (!res.ok) throw await failure('Upload', res);
  }

  async function remove(path) {
    await call(API + 'files/delete_v2', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) });
  }

  async function getJson(path, def) {
    const res = await download(path);
    if (!res) return def;
    try { return await res.json(); } catch (e) { return def; }
  }
  const putJson = (path, obj) => upload(path, new Blob([JSON.stringify(obj)], { type: 'application/json' }));

  /* ---------------- Abgleich ---------------- */

  const BOOK_FIELDS = ['id', 'title', 'author', 'type', 'pages', 'size', 'added', 'blocks', 'pos', 'progress', 'pdfPage',
    'mode', 'lastRead', 'posUpdated', 'metaUpdated', 'online'];
  const POS_FIELDS = ['pos', 'progress', 'pdfPage', 'mode', 'lastRead', 'posUpdated'];
  const META_FIELDS = ['title', 'author', 'online', 'metaUpdated'];

  const pick = (o, f) => { const r = {}; f.forEach(k => { if (o[k] !== undefined) r[k] = o[k]; }); return r; };
  const upd = b => Math.max(b.posUpdated || 0, b.metaUpdated || 0, b.added || 0);

  /** Texte und PDFs noch nicht hochgeladener Bücher hochladen. */
  async function uploadPending() {
    const books = (await DB.all('books')).filter(b => !b.remote && !b.uploaded && !b.noSync);
    for (const b of books) {
      setStatus('busy', '„' + b.title + '“ wird in die Dropbox hochgeladen …');
      const content = await DB.get('content', b.id);
      if (!content) continue;
      await putJson('/books/' + b.id + '.json', content);
      if (b.type === 'pdf') {
        const f = await DB.get('files', b.id);
        if (f && f.blob) await upload('/books/' + b.id + '.pdf', f.blob);
      }
      const cur = await DB.get('books', b.id);
      if (cur) { cur.uploaded = true; await DB.put('books', cur); }
    }
  }

  async function syncLibrary() {
    const remote = await getJson('/library.json', { v: 1, books: {}, tomb: {} });
    remote.books = remote.books || {}; remote.tomb = remote.tomb || {};
    const localAll = await DB.all('books');
    const local = {};
    localAll.forEach(b => { if (!b.noSync && (b.uploaded || b.remote)) local[b.id] = b; });
    const localIds = new Set(localAll.map(b => b.id));
    const ltomb = await DB.getMeta('tomb:books', {});
    const out = { v: 1, books: {}, tomb: {} };
    let localChanged = false;

    const ids = new Set([...Object.keys(local), ...Object.keys(remote.books), ...Object.keys(ltomb), ...Object.keys(remote.tomb)]);
    for (const id of ids) {
      const l = local[id], r = remote.books[id];
      const tomb = Math.max(ltomb[id] || 0, remote.tomb[id] || 0);
      if (tomb && tomb >= Math.max(l ? upd(l) : 0, r ? upd(r) : 0)) {
        out.tomb[id] = tomb;
        if (localIds.has(id)) {
          const lb = localAll.find(b => b.id === id);
          if (!lb.noSync) { await DB.del('books', id); await DB.del('content', id); await DB.del('files', id); localChanged = true; }
        }
        continue;
      }
      if (l && !r) { out.books[id] = pick(l, BOOK_FIELDS); continue; }
      if (r && !l) {
        if (!localIds.has(id)) { await DB.put('books', Object.assign(pick(r, BOOK_FIELDS), { remote: true, uploaded: true })); localChanged = true; }
        out.books[id] = r;
        continue;
      }
      // beide vorhanden: Lesestand und Angaben jeweils vom neueren Stand
      const m = Object.assign({}, pick(l, BOOK_FIELDS));
      let changed = false;
      if ((r.posUpdated || 0) > (l.posUpdated || 0)) { Object.assign(m, pick(r, POS_FIELDS)); changed = true; }
      if ((r.metaUpdated || 0) > (l.metaUpdated || 0)) { Object.assign(m, pick(r, META_FIELDS)); changed = true; }
      if (changed) { await DB.put('books', Object.assign({}, l, m)); localChanged = true; }
      out.books[id] = m;
    }
    if (JSON.stringify(out) !== JSON.stringify(remote)) await putJson('/library.json', out);
    // erledigte Löschungen: Dateien in der Dropbox entfernen
    for (const id of Object.keys(ltomb)) {
      if (!remote.tomb[id]) { try { await remove('/books/' + id + '.json'); await remove('/books/' + id + '.pdf'); } catch (e) { /* egal */ } }
    }
    return localChanged;
  }

  function mergeMap(localRecs, localTomb, remoteRecs, remoteTomb, keyOf) {
    const out = { recs: {}, tomb: {} };
    const keys = new Set([...Object.keys(localRecs), ...Object.keys(remoteRecs), ...Object.keys(localTomb), ...Object.keys(remoteTomb)]);
    keys.forEach(k => {
      const l = localRecs[k], r = remoteRecs[k];
      const t = Math.max(localTomb[k] || 0, remoteTomb[k] || 0);
      const lu = l ? l.updated || 0 : 0, ru = r ? r.updated || 0 : 0;
      if (t && t >= Math.max(lu, ru)) { out.tomb[k] = t; return; }
      out.recs[k] = lu >= ru ? l : r;
    });
    return out;
  }

  async function syncWords() {
    const remote = await getJson('/words.json', { v: 1, words: {}, wtomb: {}, gloss: {}, gtomb: {} });
    const lw = {}; (await DB.all('words')).forEach(r => { lw[r.w] = r; });
    const lg = {}; (await DB.all('glossary')).forEach(g => { lg[g.t] = g; });
    const wt = await DB.getMeta('tomb:words', {});
    const gt = await DB.getMeta('tomb:gloss', {});
    const W = mergeMap(lw, wt, remote.words || {}, remote.wtomb || {});
    const G = mergeMap(lg, gt, remote.gloss || {}, remote.gtomb || {});
    let changed = false;
    // lokal übernehmen
    for (const k of Object.keys(W.recs)) if (W.recs[k] !== lw[k]) { await DB.put('words', W.recs[k]); changed = true; }
    for (const k of Object.keys(W.tomb)) if (lw[k]) { await DB.del('words', k); changed = true; }
    for (const k of Object.keys(G.recs)) if (G.recs[k] !== lg[k]) { await DB.put('glossary', G.recs[k]); changed = true; }
    for (const k of Object.keys(G.tomb)) if (lg[k]) { await DB.del('glossary', k); changed = true; }
    await DB.setMeta('tomb:words', W.tomb);
    await DB.setMeta('tomb:gloss', G.tomb);
    const out = { v: 1, words: W.recs, wtomb: W.tomb, gloss: G.recs, gtomb: G.tomb };
    const norm = o => JSON.stringify([o.words || {}, o.wtomb || {}, o.gloss || {}, o.gtomb || {}]);
    if (norm(out) !== norm(remote)) await putJson('/words.json', out);
    return changed;
  }

  async function run() {
    if (!(await connected())) { setStatus('off', ''); return; }
    if (!navigator.onLine) { setStatus('offline', 'Offline – Abgleich folgt, sobald Internet da ist.'); return; }
    if (running) { again = true; return; }
    running = true;
    let changed = { lib: false, words: false };
    try {
      setStatus('busy', 'Abgleich läuft …');
      await uploadPending();
      changed.lib = await syncLibrary();
      changed.words = await syncWords();
      await DB.setMeta('lastSync', Date.now());
      setStatus('ok', 'Abgeglichen');
    } catch (e) {
      console.warn('Sync', e);
      setStatus('error', e.message || String(e));
    }
    running = false;
    document.dispatchEvent(new CustomEvent('sync-done', { detail: changed }));
    if (again) { again = false; setTimeout(run, 500); }
  }

  /** Nach lokalen Änderungen: Abgleich gebündelt etwas später auslösen. */
  function touch(delay = 8000) {
    clearTimeout(timer);
    timer = setTimeout(run, delay);
  }

  /** Lädt Text (und ggf. PDF) eines Buches aus der Dropbox auf dieses Gerät. */
  async function fetchBook(book, progress) {
    progress && progress('Text wird geladen …');
    const res = await download('/books/' + book.id + '.json');
    if (!res) throw new Error('Das Buch ist in der Dropbox (noch) nicht vollständig vorhanden. Bitte auf dem anderen Gerät die App einmal mit Internet öffnen.');
    const content = await res.json();
    await DB.put('content', content);
    if (book.type === 'pdf') {
      progress && progress('PDF wird geladen …');
      const f = await download('/books/' + book.id + '.pdf');
      if (f) await DB.put('files', { id: book.id, blob: await f.blob() });
    }
    book.remote = false;
    book.uploaded = true;
    await DB.put('books', book);
    return content;
  }

  async function tombBook(id) {
    const t = await DB.getMeta('tomb:books', {});
    t[id] = Date.now();
    await DB.setMeta('tomb:books', t);
    touch(1000);
  }
  async function tombWord(kind, k) {
    const name = kind === 'gloss' ? 'tomb:gloss' : 'tomb:words';
    const t = await DB.getMeta(name, {});
    t[k] = Date.now();
    await DB.setMeta(name, t);
    touch();
  }

  return {
    connect, disconnect, handleRedirect, connected, run, touch, fetchBook, tombBook, tombWord, sha256Hex,
    status: () => status,
    onStatus: f => listeners.push(f),
    // nur für Tests
    _api: { download, upload, remove }
  };
})();
