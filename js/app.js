/* LIBRIA – Hauptlogik: Bibliothek, Wort-Popup, Wörter, Glossar, Einstellungen, Tagesziel */
'use strict';

const $ = id => document.getElementById(id);
const esc = s => Text.escapeHtml(s == null ? '' : s);

/* ======================= Wörter (Markierungen) ======================= */
const Words = (() => {
  const map = new Map();   // Schlüssel -> { w, st, tr, ipa, ctx, book, added, updated }
  const glossary = new Map();
  let phrases = null;

  async function load() {
    (await DB.all('words')).forEach(r => map.set(r.w, r));
    (await DB.all('glossary')).forEach(g => glossary.set(g.t, g));
  }
  return {
    load,
    status: k => { const r = map.get(k); return r && !r.w.includes(' ') ? r.st : 0; },
    get: k => map.get(k),
    all: () => Array.from(map.values()),
    async set(rec) {
      rec.updated = Date.now();
      if (!rec.added) rec.added = rec.updated;
      map.set(rec.w, rec);
      phrases = null;
      await DB.put('words', rec);
    },
    async remove(k) { map.delete(k); phrases = null; await DB.del('words', k); },
    phraseIndex() {
      if (phrases) return phrases;
      phrases = new Map();
      map.forEach(r => {
        if (!r.w.includes(' ')) return;
        const parts = r.w.split(' ');
        if (!phrases.has(parts[0])) phrases.set(parts[0], []);
        phrases.get(parts[0]).push({ parts, status: r.st });
      });
      return phrases;
    },
    gloss: t => glossary.get(t),
    glossAll: () => Array.from(glossary.values()).sort((a, b) => a.t.localeCompare(b.t)),
    async glossSet(g) { g.updated = Date.now(); glossary.set(g.t, g); await DB.put('glossary', g); },
    async glossDel(t) { glossary.delete(t); await DB.del('glossary', t); }
  };
})();

/* ======================= App ======================= */
const App = (() => {
  let currentBook = null, currentContent = null, mode = 'flow';

  /* ---------- Hilfen ---------- */
  function toast(msg, ms = 2600) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, ms);
  }

  function dialog(title, bodyHtml, buttons) {
    return new Promise(resolve => {
      $('dlg-title').textContent = title;
      $('dlg-body').innerHTML = bodyHtml;
      const box = $('dlg-actions');
      box.innerHTML = '';
      buttons.forEach(b => {
        const el = document.createElement('button');
        el.className = 'btn' + (b.primary ? ' primary' : '');
        el.textContent = b.label;
        el.onclick = () => { $('dialog').hidden = true; resolve(b.value); };
        box.appendChild(el);
      });
      $('dialog').hidden = false;
    });
  }

  function download(name, text, type = 'text/plain') {
    const blob = new Blob([text], { type: type + ';charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  /* ---------- Navigation ---------- */
  function show(view) {
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
    if (view !== 'reader' && currentBook) closeBook();
    if (view === 'library') renderLibrary();
    if (view === 'words') renderWords();
    if (view === 'glossary') renderGlossary();
    if (view === 'settings') renderSettings();
    Goal.render();
  }

  /* ---------- Darstellung ---------- */
  function applyLook() {
    const r = document.documentElement;
    r.classList.toggle('eink', !!Settings.get('eink'));
    r.classList.toggle('dark', !!Settings.get('dark') && !Settings.get('eink'));
    r.style.setProperty('--read-size', Settings.get('size') + 'px');
    r.style.setProperty('--read-lh', Settings.get('lh'));
    r.classList.toggle('font-sans', Settings.get('font') === 'sans');
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = r.classList.contains('dark') ? '#1b1b1d' : '#ffffff';
  }

  /* ======================= Bibliothek ======================= */
  async function renderLibrary() {
    const books = (await DB.all('books')).sort((a, b) => (b.lastRead || b.added) - (a.lastRead || a.added));
    const ul = $('book-list');
    ul.innerHTML = books.map(b => {
      const pct = Math.round((b.progress || 0) * 100);
      const kind = b.type.toUpperCase() + (b.pages ? ' · ' + b.pages + ' S.' : '');
      return '<li class="book" data-id="' + esc(b.id) + '">' +
        '<div class="book-main"><div class="book-title">' + esc(b.title) + '</div>' +
        '<div class="muted small">' + esc(b.author ? b.author + ' · ' : '') + kind + ' · ' + pct + ' %</div>' +
        '<div class="bar"><span style="width:' + pct + '%"></span></div></div>' +
        '<button class="icon-btn del" data-del="' + esc(b.id) + '" aria-label="Entfernen">✕</button></li>';
    }).join('');
    $('empty-lib').hidden = books.length > 0;
  }

  async function importFiles(files) {
    const st = $('import-status');
    for (const file of files) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!['epub', 'pdf', 'txt'].includes(ext)) { toast('Nicht unterstützt: ' + file.name); continue; }
      st.hidden = false;
      st.textContent = file.name + ' wird eingelesen …';
      try {
        const res = await Importers[ext](file, p => { st.textContent = file.name + ' wird eingelesen … ' + p + ' %'; });
        const id = uid();
        const total = res.sections.reduce((a, s) => a + s.blocks.length, 0);
        const book = {
          id, type: ext, title: res.meta.title, author: res.meta.author || '', pages: res.meta.pages || 0,
          size: file.size, added: Date.now(), lastRead: Date.now(), pos: { s: 0, b: 0 }, progress: 0,
          blocks: total, online: !!Settings.get('onlineDefault'), mode: 'flow'
        };
        await DB.put('content', { id, sections: res.sections });
        if (ext === 'pdf') await DB.put('files', { id, blob: file });
        await DB.put('books', book);
        toast('„' + book.title + '“ hinzugefügt.');
      } catch (e) {
        console.error(e);
        await dialog('Import nicht möglich', '<p>' + esc(file.name) + '</p><p>' + esc(e.message || String(e)) + '</p>', [{ label: 'OK', value: 1, primary: true }]);
      }
    }
    st.hidden = true;
    renderLibrary();
  }

  async function deleteBook(id) {
    const b = await DB.get('books', id);
    const ok = await dialog('Buch entfernen?', '<p>„' + esc(b.title) + '“ wird von diesem Gerät entfernt. Ihre gesammelten Wörter bleiben erhalten.</p>',
      [{ label: 'Abbrechen', value: false }, { label: 'Entfernen', value: true, primary: true }]);
    if (!ok) return;
    await DB.del('books', id); await DB.del('content', id); await DB.del('files', id);
    renderLibrary();
  }

  /* ======================= Leser ======================= */
  async function openBook(id) {
    const book = await DB.get('books', id);
    const content = await DB.get('content', id);
    if (!book || !content) { toast('Buch nicht gefunden.'); return; }
    currentBook = book; currentContent = content;
    show('reader');
    $('reader-title').textContent = book.title;
    $('btn-mode').hidden = book.type !== 'pdf';
    updateOnlineBtn();
    mode = book.type === 'pdf' && book.mode === 'pdf' ? 'pdf' : 'flow';
    await setMode(mode, true);
    Goal.start();
  }

  function closeBook() {
    Reader.close();
    PdfView.close();
    currentBook = null; currentContent = null;
    closeSheet();
    Goal.stop();
  }

  async function setMode(m, initial) {
    const fromPage = currentBook.pdfPage || 1;
    mode = m;
    currentBook.mode = m;
    $('flow-viewport').hidden = m !== 'flow';
    $('pdf-viewport').hidden = m !== 'pdf';
    $('btn-mode').textContent = m === 'pdf' ? 'Lesemodus' : 'Original-PDF';
    $('btn-read').hidden = m === 'pdf';
    $('btn-font-minus').textContent = m === 'pdf' ? '−' : 'A−';
    $('btn-font-plus').textContent = m === 'pdf' ? '+' : 'A+';
    if (m === 'pdf') {
      Reader.stopReading();
      try {
        await PdfView.open(currentBook, fromPage);
      } catch (e) {
        toast(e.message || String(e), 4000);
        return setMode('flow');
      }
    } else {
      PdfView.close();
      Reader.open(currentBook, currentContent);
      if (!initial && currentBook.type === 'pdf') Reader.gotoPdfPage(fromPage);
    }
    DB.put('books', currentBook);
    updateReaderInfo();
  }

  function updateReaderInfo() {
    if (!currentBook) return;
    if (mode === 'pdf') {
      const i = PdfView.info();
      $('page-info').textContent = 'Seite ' + i.page + ' / ' + i.pages + (i.zoom !== 1 ? ' · ' + Math.round(i.zoom * 100) + ' %' : '');
    } else {
      const i = Reader.info();
      $('page-info').textContent = 'Abschnitt ' + (i.sec + 1) + '/' + i.secCount + ' · Seite ' + (i.page + 1) + '/' + i.pages + ' · ' + Math.round(i.progress * 100) + ' %';
      $('btn-read').textContent = i.reading ? '■ Stopp' : '▶ Vorlesen';
      $('btn-read').classList.toggle('on', i.reading);
    }
  }

  function updateOnlineBtn() {
    const on = currentBook && currentBook.online;
    $('btn-online').textContent = 'Online: ' + (on ? 'an' : 'aus');
    $('btn-online').classList.toggle('on', !!on);
  }

  async function showToc() {
    const titles = Reader.sections();
    const cur = Reader.info().sec;
    const html = '<ul class="toc">' + titles.map((t, i) =>
      '<li><button class="toc-item' + (i === cur ? ' on' : '') + '" data-sec="' + i + '">' + esc(t) + '</button></li>').join('') + '</ul>';
    const p = dialog('Inhalt', html, [{ label: 'Schließen', value: -1 }]);
    $('dlg-body').querySelectorAll('[data-sec]').forEach(b => b.onclick = () => {
      $('dialog').hidden = true;
      const s = Number(b.dataset.sec);
      if (mode === 'pdf') {
        const blk = currentContent.sections[s].blocks[0];
        PdfView.gotoPage(blk && blk.pg || 1);
      } else Reader.gotoBlock(s, 0);
    });
    const el = $('dlg-body').querySelector('.toc-item.on');
    if (el) el.scrollIntoView({ block: 'center' });
    await p;
  }

  async function ensureOnlineAllowed() {
    if (!currentBook || currentBook.online) return true;
    const ok = await dialog('Online übersetzen?',
      '<p>Für dieses Dokument ist die Online-Übersetzung ausgeschaltet. Wenn Sie sie erlauben, wird der Satz an ' +
      (Settings.get('provider') === 'deepl' ? 'DeepL' : 'MyMemory') + ' gesendet.</p>' +
      '<p class="muted small">Bitte nicht für interne oder vertrauliche Dokumente verwenden.</p>',
      [{ label: 'Abbrechen', value: false }, { label: 'Für dieses Dokument erlauben', value: true, primary: true }]);
    if (ok) { currentBook.online = true; DB.put('books', currentBook); updateOnlineBtn(); }
    return ok;
  }

  /* ======================= Wort-Popup ======================= */
  let ctx = null;
  let audioUrl = '';

  function ctxFromSpan(span) {
    const spans = [span];
    const build = list => ({
      word: list.map(s => s.textContent).join(' '),
      sentence: span.closest('.s') ? span.closest('.s').textContent : '',
      sentenceEl: span.closest('.s'),
      extend() {
        let n = list[list.length - 1].nextSibling;
        while (n && !(n.nodeType === 1 && n.classList.contains('w'))) {
          if (n.nodeType === 3 && /[.!?;:]/.test(n.textContent)) return null;
          n = n.nextSibling;
        }
        return n && list.length < 4 ? build(list.concat(n)) : null;
      }
    });
    return build(spans);
  }

  async function openWord(c) {
    ctx = c;
    const key = Text.norm(c.word.replace(/\s+/g, ' '));
    $('sh-word').textContent = c.word;
    $('sh-ipa').textContent = '';
    $('sh-body').innerHTML = '<div class="muted">Suche …</div>';
    $('sh-sentence').textContent = c.sentence;
    $('sh-sent-out').textContent = '';
    $('sh-read-from').hidden = !c.sentenceEl;
    $('sh-extend').hidden = !c.extend || !c.extend();
    $('sh-audio').hidden = true;
    audioUrl = '';
    $('sheet').hidden = false;
    markStatusButtons(key);

    // automatisch als "neu" merken, wenn noch nicht vorhanden
    let rec = Words.get(key);
    const html = [];
    const g = Words.gloss(key);
    if (g) html.push('<div class="entry gloss"><div class="tag">Mein Glossar</div><div class="tr">' + esc(g.tr) + '</div>' + (g.note ? '<div class="muted small">' + esc(g.note) + '</div>' : '') + '</div>');

    const res = await Dict.lookup(key);
    if (ctx !== c) return;
    let ipa = '';
    let firstTr = g ? g.tr : '';
    if (res.entries.length) {
      if (res.key !== key) html.push('<div class="muted small">Grundform: <b>' + esc(res.key) + '</b></div>');
      res.entries.forEach(e => {
        if (!ipa && e.ipa) ipa = e.ipa;
        if (!g && shortTrans(e.trans) && (firstTr.match(/ \/ /g) || []).length < 1) {
          firstTr = firstTr ? firstTr + ' / ' + shortTrans(e.trans) : shortTrans(e.trans);
        }
        html.push('<div class="entry"><div class="head">' + esc(e.head) + (e.ipa ? ' <span class="ipa">' + esc(e.ipa) + '</span>' : '') + '</div>' +
          '<div class="tr">' + formatTrans(e.trans) + '</div>' +
          (e.note ? '<div class="muted small">' + esc(e.note) + '</div>' : '') +
          (e.ex ? '<div class="ex">' + esc(e.ex.replace(/^"(.*?)"\s+-\s+/, '$1 → ')) + '</div>' : '') +
          '</div>');
      });
    } else if (!g) {
      html.push('<div class="muted">' + esc(res.error || 'Nicht im Offline-Wörterbuch gefunden.') + '</div>');
    }
    html.push('<div class="actions-row"><button class="chip" id="sh-online-word">Online übersetzen (im Satzzusammenhang)</button></div><div id="sh-online-out" class="sent-out"></div>');
    $('sh-body').innerHTML = html.join('');
    $('sh-ipa').textContent = ipa;
    $('sh-online-word').onclick = () => onlineWord(c, key);

    if (!rec) {
      rec = { w: key, st: 1, tr: shortTrans(firstTr), ipa, ctx: c.sentence.slice(0, 400), book: currentBook ? currentBook.title : '' };
      await Words.set(rec);
      refreshMarks();
    } else if ((!rec.tr && firstTr) || (!rec.ipa && ipa)) {
      rec.tr = rec.tr || shortTrans(firstTr);
      rec.ipa = rec.ipa || ipa;
      await Words.set(rec);
    }
    markStatusButtons(key);

    // echte Aufnahme online (nur Einzelwörter)
    if (!key.includes(' ') && navigator.onLine) {
      Online.pronunciation(res.key || key).then(p => {
        if (ctx !== c || !p) return;
        if (p.audio) { audioUrl = p.audio; $('sh-audio').hidden = false; }
        if (!$('sh-ipa').textContent && p.ipa) $('sh-ipa').textContent = p.ipa;
      });
    }
  }

  function formatTrans(t) {
    return esc(t).replace(/&lt;([^&]*)&gt;/g, '<span class="gram">$1</span>').replace(/\[([^\]]+)\]/g, '<span class="dom">$1</span>');
  }
  function shortTrans(t) {
    return (t || '').replace(/<[^>]*>/g, '').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim().split(';')[0].slice(0, 120);
  }

  async function onlineWord(c, key) {
    const out = $('sh-online-out');
    if (!(await ensureOnlineAllowed())) return;
    out.textContent = 'Übersetze …';
    try {
      const r = await Online.translate(c.word, c.sentence);
      if (ctx !== c) return;
      out.textContent = r.text + (r.cached ? ' (gespeichert)' : '');
      const rec = Words.get(key);
      if (rec && !rec.tr) { rec.tr = r.text; Words.set(rec); }
    } catch (e) { out.textContent = e.message; }
  }

  function markStatusButtons(key) {
    const rec = Words.get(key);
    document.querySelectorAll('#sheet .st').forEach(b => b.classList.toggle('on', !!rec && String(rec.st) === b.dataset.st));
  }

  async function setStatus(st) {
    if (!ctx) return;
    const key = Text.norm(ctx.word.replace(/\s+/g, ' '));
    if (st === 0) { await Words.remove(key); closeSheet(); }
    else {
      const rec = Words.get(key) || { w: key, ctx: ctx.sentence.slice(0, 400), book: currentBook ? currentBook.title : '' };
      rec.st = st;
      await Words.set(rec);
      markStatusButtons(key);
      if (st === 3) setTimeout(closeSheet, 250);
    }
    refreshMarks();
  }

  function refreshMarks() { if (mode === 'flow' && currentBook) Reader.refreshMarks(); }

  function closeSheet() { $('sheet').hidden = true; ctx = null; }

  /* ======================= Wörterliste ======================= */
  function renderWords() {
    const f = $('word-filter').value;
    const q = $('word-search').value.trim().toLowerCase();
    const list = Words.all()
      .filter(r => f === 'all' || String(r.st) === f)
      .filter(r => !q || r.w.includes(q) || (r.tr || '').toLowerCase().includes(q))
      .sort((a, b) => b.updated - a.updated);
    $('word-count').textContent = list.length + ' Einträge';
    const label = { 1: 'Neu', 2: 'Lerne', 3: 'Kenne' };
    $('word-list').innerHTML = list.slice(0, 500).map(r =>
      '<li class="word-item" data-w="' + esc(r.w) + '">' +
      '<div class="wi-top"><b>' + esc(r.w) + '</b> <span class="ipa">' + esc(r.ipa || '') + '</span>' +
      '<button class="chip small say" data-say="' + esc(r.w) + '">🔊</button>' +
      '<span class="badge s' + r.st + '">' + label[r.st] + '</span></div>' +
      '<div class="tr">' + esc(r.tr || '') + '</div>' +
      (r.ctx ? '<div class="ctx">' + highlightIn(r.ctx, r.w) + '</div>' : '') +
      '<div class="wi-actions">' +
      [1, 2, 3].map(s => '<button class="st small' + (r.st === s ? ' on' : '') + '" data-set="' + s + '">' + label[s] + '</button>').join('') +
      '<button class="st small" data-set="0">Löschen</button></div></li>').join('');
  }

  function highlightIn(text, w) {
    const e = esc(text);
    const re = new RegExp('\\b(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+') + ')', 'i');
    return e.replace(re, '<mark>$1</mark>');
  }

  function csvCell(s) { return '"' + String(s || '').replace(/"/g, '""') + '"'; }

  function exportCsv() {
    const rows = [['Wort', 'Übersetzung', 'Lautschrift', 'Status', 'Beispielsatz', 'Buch', 'Hinzugefügt']];
    const label = { 1: 'neu', 2: 'lerne', 3: 'kenne' };
    Words.all().forEach(r => rows.push([r.w, r.tr, r.ipa, label[r.st], r.ctx, r.book, new Date(r.added).toISOString().slice(0, 10)]));
    download('libria-woerter.csv', '\ufeff' + rows.map(r => r.map(csvCell).join(';')).join('\r\n'), 'text/csv');
  }

  function exportAnki() {
    // Tab-getrennt: Vorderseite (Wort + Satz), Rückseite (Übersetzung + Lautschrift)
    const lines = Words.all().filter(r => r.st < 3).map(r => {
      const front = esc(r.w) + (r.ctx ? '<br><small>' + highlightIn(r.ctx, r.w) + '</small>' : '');
      const back = esc(r.tr || '') + (r.ipa ? '<br>' + esc(r.ipa) : '');
      return (front + '\t' + back).replace(/[\r\n]+/g, ' ');
    });
    download('libria-anki.txt', '#separator:tab\n#html:true\n' + lines.join('\n'));
  }

  /* ======================= Glossar ======================= */
  function renderGlossary() {
    $('gloss-list').innerHTML = Words.glossAll().map(g =>
      '<li class="word-item"><div class="wi-top"><b>' + esc(g.t) + '</b>' +
      '<button class="icon-btn del" data-gdel="' + esc(g.t) + '" aria-label="Löschen">✕</button></div>' +
      '<div class="tr">' + esc(g.tr) + '</div>' + (g.note ? '<div class="muted small">' + esc(g.note) + '</div>' : '') + '</li>').join('') ||
      '<li class="muted">Noch keine Einträge.</li>';
  }

  /* ======================= Einstellungen ======================= */
  function renderSettings() {
    $('set-eink').checked = Settings.get('eink');
    $('set-dark').checked = Settings.get('dark');
    $('set-font').value = Settings.get('font');
    $('set-size').value = Settings.get('size');
    $('set-lh').value = Settings.get('lh');
    $('set-rate').value = Settings.get('rate');
    $('rate-val').textContent = Number(Settings.get('rate')).toFixed(2) + '×';
    $('set-skipcite').checked = Settings.get('skipCite');
    $('set-goal').value = Settings.get('goal');
    $('set-online-default').checked = Settings.get('onlineDefault');
    $('set-provider').value = Settings.get('provider');
    $('set-mm-email').value = Settings.get('mmEmail');
    $('set-deepl-url').value = Settings.get('deeplUrl');
    $('set-deepl-secret').value = Settings.get('deeplSecret');
    providerBoxes();
    fillVoices();
    Dict.status().then(s => { $('dict-status').textContent = s.stored + ' von ' + s.total + ' Teilen offline gespeichert.'; });
    Goal.statsText().then(t => { $('stats-box').innerHTML = t; });
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(e => {
        $('storage-info').textContent = 'Belegt: ' + (e.usage / 1048576).toFixed(0) + ' MB von ca. ' + (e.quota / 1048576 / 1024).toFixed(1) + ' GB verfügbar.';
      });
    }
  }

  function providerBoxes() {
    const p = Settings.get('provider');
    $('mymemory-box').hidden = p !== 'mymemory';
    $('deepl-box').hidden = p !== 'deepl';
  }

  function fillVoices() {
    const sel = $('set-voice');
    const vs = TTS.voices();
    if (!TTS.available) {
      sel.innerHTML = '<option>Keine Sprachausgabe verfügbar</option>';
      $('voice-hint').textContent = 'Dieser Browser bietet keine Sprachausgabe. Unter Android: Chrome verwenden und in den Systemeinstellungen eine Sprachausgabe (z. B. „Sprachausgabe von Google“) installieren.';
      return;
    }
    sel.innerHTML = vs.map(v => '<option value="' + esc(v.voiceURI) + '">' + esc(v.name) + ' (' + esc(v.lang) + ')</option>').join('');
    const cur = TTS.voice();
    if (cur) sel.value = cur.voiceURI;
    $('voice-hint').textContent = vs.length ? '' : 'Keine englische Stimme gefunden. Bitte in den Android-Einstellungen unter „Sprachausgabe“ Englisch installieren.';
  }

  async function backup() {
    const data = {
      app: 'libria', version: 1, exported: new Date().toISOString(),
      settings: (() => { const s = Settings.all(); delete s.deeplSecret; return s; })(),
      words: Words.all(), glossary: Words.glossAll()
    };
    download('libria-sicherung-' + todayKey() + '.json', JSON.stringify(data), 'application/json');
    $('backup-status').textContent = 'Sicherung erstellt (' + data.words.length + ' Wörter, ' + data.glossary.length + ' Glossar-Einträge). Das DeepL-Passwort ist aus Sicherheitsgründen nicht enthalten.';
  }

  async function restore(file) {
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== 'libria') throw new Error('Keine LIBRIA-Sicherung.');
      let nw = 0, ng = 0;
      for (const r of data.words || []) {
        const cur = Words.get(r.w);
        if (!cur || (r.updated || 0) > (cur.updated || 0)) { await DB.put('words', r); nw++; }
      }
      for (const g of data.glossary || []) {
        const cur = Words.gloss(g.t);
        if (!cur || (g.updated || 0) > (cur.updated || 0)) { await Words.glossSet(g); ng++; }
      }
      if (data.settings && (data.settings.updated || 0) > (Settings.get('updated') || 0)) {
        const keep = Settings.get('deeplSecret');
        Settings.merge(data.settings);
        Settings.set('deeplSecret', keep);
        applyLook();
      }
      await Words.load();
      $('backup-status').textContent = 'Import fertig: ' + nw + ' Wörter und ' + ng + ' Glossar-Einträge übernommen.';
      renderSettings();
    } catch (e) {
      $('backup-status').textContent = 'Import fehlgeschlagen: ' + e.message;
    }
  }

  /* ======================= Ereignisse ======================= */
  function bind() {
    document.querySelectorAll('[data-nav]').forEach(b => b.onclick = () => show(b.dataset.nav));
    $('file-input').onchange = e => { importFiles(Array.from(e.target.files)); e.target.value = ''; };
    $('book-list').onclick = e => {
      const del = e.target.closest('[data-del]');
      if (del) { deleteBook(del.dataset.del); return; }
      const li = e.target.closest('.book');
      if (li) openBook(li.dataset.id);
    };

    // Leser
    $('btn-back').onclick = () => show('library');
    $('btn-prev').onclick = () => (mode === 'pdf' ? PdfView.prev() : Reader.prev());
    $('btn-next').onclick = () => (mode === 'pdf' ? PdfView.next() : Reader.next());
    $('btn-mode').onclick = () => setMode(mode === 'pdf' ? 'flow' : 'pdf');
    $('btn-toc').onclick = showToc;
    $('btn-read').onclick = () => {
      if (Reader.isReading()) Reader.stopReading();
      else if (!TTS.available) toast('Keine Sprachausgabe verfügbar.');
      else Reader.readFrom();
    };
    const fontStep = d => {
      if (mode === 'pdf') { PdfView.zoomBy(d > 0 ? 1.2 : 1 / 1.2); return; }
      Settings.set('size', Math.max(14, Math.min(34, Settings.get('size') + d)));
      applyLook();
      Reader.relayout();
    };
    $('btn-font-minus').onclick = () => fontStep(-1);
    $('btn-font-plus').onclick = () => fontStep(1);
    $('btn-online').onclick = () => {
      if (!currentBook) return;
      currentBook.online = !currentBook.online;
      DB.put('books', currentBook);
      updateOnlineBtn();
      toast(currentBook.online ? 'Online-Übersetzung für dieses Dokument erlaubt.' : 'Online-Übersetzung für dieses Dokument aus.');
    };

    // Popup
    $('sh-close').onclick = closeSheet;
    $('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
    $('sh-say').onclick = () => ctx && TTS.speak(ctx.word);
    $('sh-say-slow').onclick = () => ctx && TTS.speak(ctx.word, { rate: 0.55 });
    $('sh-audio').onclick = () => { if (audioUrl) new Audio(audioUrl).play().catch(() => toast('Aufnahme nicht abspielbar.')); };
    $('sh-extend').onclick = () => { if (ctx && ctx.extend) { const n = ctx.extend(); if (n) openWord(n); } };
    document.querySelectorAll('#sheet .st').forEach(b => b.onclick = () => setStatus(Number(b.dataset.st)));
    $('sh-sent-say').onclick = () => ctx && TTS.speak(Text.forSpeech(ctx.sentence, Settings.get('skipCite')));
    $('sh-read-from').onclick = () => { if (ctx && ctx.sentenceEl) { const el = ctx.sentenceEl; closeSheet(); Reader.readFrom(el); } };
    $('sh-sent-tr').onclick = async () => {
      if (!ctx) return;
      const c = ctx;
      if (!(await ensureOnlineAllowed())) return;
      $('sh-sent-out').textContent = 'Übersetze …';
      try {
        const r = await Online.translate(c.sentence);
        if (ctx === c) $('sh-sent-out').textContent = r.text;
      } catch (e) { if (ctx === c) $('sh-sent-out').textContent = e.message; }
    };

    // Wörter
    $('word-filter').onchange = renderWords;
    $('word-search').oninput = renderWords;
    $('word-list').onclick = async e => {
      const say = e.target.closest('[data-say]');
      if (say) { TTS.speak(say.dataset.say); return; }
      const set = e.target.closest('[data-set]');
      if (!set) return;
      const w = set.closest('[data-w]').dataset.w;
      const st = Number(set.dataset.set);
      if (st === 0) await Words.remove(w);
      else { const r = Words.get(w); r.st = st; await Words.set(r); }
      renderWords();
    };
    $('btn-export-csv').onclick = exportCsv;
    $('btn-export-anki').onclick = exportAnki;

    // Glossar
    $('gloss-form').onsubmit = async e => {
      e.preventDefault();
      const t = Text.norm($('gloss-term').value.trim().replace(/\s+/g, ' '));
      if (!t) return;
      await Words.glossSet({ t, tr: $('gloss-trans').value.trim(), note: $('gloss-note').value.trim() });
      e.target.reset();
      renderGlossary();
    };
    $('gloss-list').onclick = async e => {
      const d = e.target.closest('[data-gdel]');
      if (d) { await Words.glossDel(d.dataset.gdel); renderGlossary(); }
    };

    // Einstellungen
    const bindSet = (id, key, conv = v => v, prop = 'value', after) => {
      $(id).addEventListener('change', () => { Settings.set(key, conv($(id)[prop])); applyLook(); after && after(); });
    };
    bindSet('set-eink', 'eink', Boolean, 'checked');
    bindSet('set-dark', 'dark', Boolean, 'checked');
    bindSet('set-font', 'font');
    bindSet('set-size', 'size', Number);
    bindSet('set-lh', 'lh', Number);
    bindSet('set-voice', 'voice');
    bindSet('set-rate', 'rate', Number, 'value', () => { $('rate-val').textContent = Number(Settings.get('rate')).toFixed(2) + '×'; });
    bindSet('set-skipcite', 'skipCite', Boolean, 'checked');
    bindSet('set-goal', 'goal', v => Math.max(5, Math.min(120, Number(v) || 15)), 'value', () => Goal.render());
    bindSet('set-online-default', 'onlineDefault', Boolean, 'checked');
    bindSet('set-provider', 'provider', String, 'value', providerBoxes);
    bindSet('set-mm-email', 'mmEmail', v => v.trim());
    bindSet('set-deepl-url', 'deeplUrl', v => v.trim());
    bindSet('set-deepl-secret', 'deeplSecret');
    $('btn-test-voice').onclick = () => TTS.speak('Hello! This is how I sound when I read your books aloud.');
    $('btn-test-deepl').onclick = async () => {
      $('deepl-status').textContent = 'Teste …';
      try { $('deepl-status').textContent = 'Funktioniert: „' + await Online.testDeepl() + '“'; }
      catch (e) { $('deepl-status').textContent = 'Fehler: ' + e.message; }
    };
    $('btn-dict-all').onclick = async () => {
      const b = $('btn-dict-all');
      b.disabled = true;
      try {
        await Dict.downloadAll((d, t) => { $('dict-status').textContent = 'Lade … ' + d + ' / ' + t; });
        $('dict-status').textContent = 'Fertig: Das Wörterbuch funktioniert jetzt auch ohne Internet.';
      } catch (e) { $('dict-status').textContent = 'Fehler: ' + e.message; }
      b.disabled = false;
    };
    $('btn-backup').onclick = backup;
    $('backup-input').onchange = e => { if (e.target.files[0]) restore(e.target.files[0]); e.target.value = ''; };
    document.addEventListener('voices-ready', () => { if ($('view-settings').classList.contains('active')) fillVoices(); });

    document.addEventListener('visibilitychange', () => { if (document.hidden) { Goal.flush(); } });
  }

  async function init() {
    applyLook();
    try { await Words.load(); } catch (e) { console.error(e); }
    Reader.init({ onChange: () => { updateReaderInfo(); Goal.activity(); }, onWord: span => openWord(ctxFromSpan(span)) });
    PdfView.init({ onChange: () => { updateReaderInfo(); Goal.activity(); }, onWord: c => openWord(c) });
    bind();
    renderLibrary();
    Goal.render();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('sw.js').catch(e => console.warn('Service Worker:', e));
    }
  }

  return { init, toast, refreshMarks };
})();

/* ======================= Tagesziel ======================= */
const Goal = (() => {
  let timer = null, lastAct = 0, pending = 0, today = null;

  async function load() {
    const d = todayKey();
    if (!today || today.d !== d) today = (await DB.get('stats', d)) || { d, sec: 0 };
    return today;
  }

  function tick() {
    // Lesezeit zählt nur, wenn in den letzten 2 Minuten geblättert/getippt wurde
    if (document.hidden || Date.now() - lastAct > 120000) return;
    pending += 5;
    if (pending >= 30) flush();
    else render();
  }

  async function flush() {
    if (!pending) return;
    const t = await load();
    t.sec += pending;
    pending = 0;
    await DB.put('stats', t);
    render();
  }

  async function render() {
    const t = await load();
    const mins = Math.floor((t.sec + pending) / 60);
    const goal = Settings.get('goal');
    const done = mins >= goal;
    const html = '<span class="goal-ring' + (done ? ' done' : '') + '">' + (done ? '✓ ' : '') + mins + '/' + goal + ' Min</span>';
    ['goal-lib', 'goal-reader', 'goal-words', 'goal-glossary', 'goal-settings'].forEach(id => { const el = $(id); if (el) el.innerHTML = html; });
  }

  async function statsText() {
    const all = (await DB.all('stats')).sort((a, b) => a.d.localeCompare(b.d));
    const goal = Settings.get('goal') * 60;
    let streak = 0;
    const d = new Date();
    const byDay = new Map(all.map(s => [s.d, s.sec]));
    if ((byDay.get(todayKey(d)) || 0) < goal) d.setDate(d.getDate() - 1); // heute zählt erst, wenn erreicht
    while ((byDay.get(todayKey(d)) || 0) >= goal) { streak++; d.setDate(d.getDate() - 1); }
    const last7 = [];
    for (let i = 6; i >= 0; i--) {
      const x = new Date(); x.setDate(x.getDate() - i);
      last7.push(Math.round((byDay.get(todayKey(x)) || 0) / 60));
    }
    const total = Math.round(all.reduce((a, s) => a + s.sec, 0) / 60);
    const words = Words.all();
    return 'Serie: <b>' + streak + ' Tag(e)</b> mit erreichtem Ziel · Letzte 7 Tage: ' + last7.join(' · ') + ' Min<br>' +
      'Gesamt gelesen: ' + total + ' Min · Wörter: ' + words.filter(w => w.st === 1).length + ' neu, ' +
      words.filter(w => w.st === 2).length + ' lerne, ' + words.filter(w => w.st === 3).length + ' kenne';
  }

  return {
    start() { lastAct = Date.now(); clearInterval(timer); timer = setInterval(tick, 5000); },
    stop() { clearInterval(timer); timer = null; flush(); },
    activity() { lastAct = Date.now(); },
    flush, render, statsText
  };
})();

document.addEventListener('DOMContentLoaded', () => App.init());
