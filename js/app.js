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
    map.clear(); glossary.clear(); phrases = null;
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
      Sync.touch();
    },
    async remove(k) { map.delete(k); phrases = null; await DB.del('words', k); await Sync.tombWord('words', k); },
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
    async glossSet(g) { g.updated = Date.now(); glossary.set(g.t, g); await DB.put('glossary', g); Sync.touch(); },
    async glossDel(t) { glossary.delete(t); await DB.del('glossary', t); await Sync.tombWord('gloss', t); }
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
    if (view !== 'cards') Cards.close();
    if (view === 'cards') Cards.open();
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
    const conn = await Sync.connected();
    ul.innerHTML = books.map(b => {
      const pct = Math.round((b.progress || 0) * 100);
      const kind = b.type.toUpperCase() + (b.pages ? ' · ' + b.pages + ' S.' : '');
      const cloud = !conn ? '' : b.remote ? ' · ☁ in Dropbox – zum Laden antippen' : b.noSync ? ' · nur auf diesem Gerät' : b.uploaded ? ' · ☁' : ' · ☁ wird hochgeladen';
      return '<li class="book' + (b.remote ? ' remote' : '') + '" data-id="' + esc(b.id) + '">' +
        '<div class="book-main"><div class="book-title">' + esc(b.title) + '</div>' +
        '<div class="muted small">' + esc(b.author ? b.author + ' · ' : '') + kind + ' · ' + pct + ' %' + cloud + '</div>' +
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
        // Gleiche Datei = gleiche Kennung auf allen Geräten (verhindert doppelte Bücher beim Abgleich)
        let id;
        try { id = 'h' + (await Sync.sha256Hex(await file.arrayBuffer())).slice(0, 20); } catch (e) { id = uid(); }
        const existing = await DB.get('books', id);
        if (existing && !existing.remote) { toast('„' + existing.title + '“ ist bereits vorhanden.'); continue; }
        const res = await Importers[ext](file, p => { st.textContent = file.name + ' wird eingelesen … ' + p + ' %'; });
        const total = res.sections.reduce((a, s) => a + s.blocks.length, 0);
        const now = Date.now();
        const book = existing ? Object.assign(existing, { remote: false, uploaded: true }) : {
          id, type: ext, title: res.meta.title, author: res.meta.author || '', pages: res.meta.pages || 0,
          size: file.size, added: now, lastRead: now, pos: { s: 0, b: 0 }, progress: 0,
          blocks: total, online: !!Settings.get('onlineDefault'), mode: 'flow',
          posUpdated: now, metaUpdated: now, noSync: !Settings.get('syncNew')
        };
        await DB.put('content', { id, sections: res.sections });
        if (ext === 'pdf') await DB.put('files', { id, blob: file });
        await DB.put('books', book);
        toast('„' + book.title + '“ hinzugefügt.');
        Sync.touch(1500);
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
    const synced = (await Sync.connected()) && !b.noSync && (b.uploaded || b.remote);
    const choice = await dialog('Buch entfernen?',
      '<p>„' + esc(b.title) + '“</p><p class="muted small">Ihre gesammelten Wörter bleiben erhalten.' +
      (synced ? ' „Nur hier“ entfernt die Datei von diesem Gerät; das Buch bleibt in der Dropbox und kann jederzeit wieder geladen werden.' : '') + '</p>',
      synced
        ? [{ label: 'Abbrechen', value: 0 }, ...(b.remote ? [] : [{ label: 'Nur hier', value: 1 }]), { label: 'Überall löschen', value: 2, primary: true }]
        : [{ label: 'Abbrechen', value: 0 }, { label: 'Entfernen', value: 2, primary: true }]);
    if (!choice) return;
    await DB.del('content', id); await DB.del('files', id);
    if (choice === 1) {
      b.remote = true;
      await DB.put('books', b);
    } else {
      await DB.del('books', id);
      if (synced) await Sync.tombBook(id);
    }
    renderLibrary();
  }

  /* ======================= Leser ======================= */
  async function openBook(id) {
    const book = await DB.get('books', id);
    if (!book) { toast('Buch nicht gefunden.'); return; }
    let content = book.remote ? null : await DB.get('content', id);
    if (!content) {
      if (!navigator.onLine) { toast('Dieses Buch liegt in der Dropbox. Zum Laden wird Internet benötigt.', 4000); return; }
      const st = $('import-status');
      st.hidden = false;
      try {
        content = await Sync.fetchBook(book, t => { st.textContent = '„' + book.title + '“: ' + t; });
      } catch (e) {
        st.hidden = true;
        toast(e.message || String(e), 5000);
        return;
      }
      st.hidden = true;
    }
    currentBook = book; currentContent = content;
    show('reader');
    $('reader-title').textContent = book.title;
    $('btn-mode').hidden = book.type !== 'pdf';
    updateOnlineBtn();
    updateSyncBtn();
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
    DB.putBook(currentBook);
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

  async function updateSyncBtn() {
    const b = $('btn-sync');
    b.hidden = !(await Sync.connected()) || !currentBook;
    if (b.hidden) return;
    b.textContent = 'Sync: ' + (currentBook.noSync ? 'aus' : 'an');
    b.classList.toggle('on', !currentBook.noSync);
  }

  async function toggleSync() {
    if (!currentBook) return;
    const b = currentBook;
    if (!b.noSync) {
      const ok = await dialog('Abgleich für dieses Dokument ausschalten?',
        '<p>„' + esc(b.title) + '“ wird aus Ihrer Dropbox und von Ihren anderen Geräten entfernt. Auf diesem Gerät bleibt es erhalten.</p>',
        [{ label: 'Abbrechen', value: false }, { label: 'Ausschalten', value: true, primary: true }]);
      if (!ok) return;
      b.noSync = true;
      b.uploaded = false;
      await DB.put('books', b);
      if (await Sync.connected()) await Sync.tombBook(b.id);
    } else {
      b.noSync = false;
      b.uploaded = false;
      b.metaUpdated = b.posUpdated = Date.now();
      await DB.put('books', b);
      Sync.touch(1000);
    }
    updateSyncBtn();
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
    if (ok) { currentBook.online = true; currentBook.metaUpdated = Date.now(); DB.putBook(currentBook).then(() => Sync.touch()); updateOnlineBtn(); }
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

    const res = await Dict.lookup(key);
    if (ctx !== c) return;
    const sorted = Sense.rankOffline(res.entries, key, res.key, c.sentence, c.word);
    const st = {
      c, key, res,
      g: Words.gloss(key),
      ranked: sorted.map(e => ({ e, match: null })),
      sentHtml: '', here: '', err: '', loading: false, offerOnline: false
    };
    const ipa = (sorted.find(e => e.ipa) || {}).ipa || '';
    $('sh-ipa').textContent = ipa;

    // automatisch als "neu" merken, wenn noch nicht vorhanden
    let rec = Words.get(key);
    let createdNow = false;
    if (!rec) {
      rec = {
        w: key, st: 1, ipa, ctx: c.sentence.slice(0, 400), book: currentBook ? currentBook.title : '',
        tr: st.g ? st.g.tr : (sorted[0] ? shortTrans(sorted[0].trans) : '')
      };
      createdNow = true;
      await Words.set(rec);
      refreshMarks();
    } else if (!rec.ipa && ipa) {
      rec.ipa = ipa;
      await Words.set(rec);
    }
    markStatusButtons(key);
    st.createdNow = createdNow;

    const canAuto = c.sentence && navigator.onLine && currentBook && currentBook.online;
    st.offerOnline = !!(c.sentence && navigator.onLine && !canAuto);
    renderWordBody(st);
    if (canAuto) findContext(st, rec, createdNow);

    // echte Aufnahme online (nur Einzelwörter)
    if (!key.includes(' ') && navigator.onLine) {
      Online.pronunciation(res.key || key).then(p => {
        if (ctx !== c || !p) return;
        if (p.audio) { audioUrl = p.audio; $('sh-audio').hidden = false; }
        if (!$('sh-ipa').textContent && p.ipa) $('sh-ipa').textContent = p.ipa;
      });
    }
  }

  /** Satz online übersetzen und daraus die passende Wörterbuch-Bedeutung bestimmen. */
  async function findContext(st, rec, createdNow) {
    const c = st.c;
    st.loading = true; st.err = ''; st.offerOnline = false;
    renderWordBody(st);
    try {
      const sent = await Online.translate(c.sentence);
      let here = '';
      if (Settings.get('provider') === 'deepl') {
        here = (await Online.translate(c.word, c.sentence)).text;
      } else if (!st.res.entries.length && !st.g) {
        here = (await Online.translate(c.word)).text;   // nicht im Wörterbuch: wenigstens das Wort
      }
      if (ctx !== c) return;
      const r = Sense.rankWithTranslation(st.ranked.map(x => x.e), sent.text, here);
      st.ranked = r.entries;
      st.sentHtml = Sense.highlight(sent.text, r.words, r.idx);
      st.here = here;
      st.sentText = sent.text;
      let best = r.entries.find(x => x.match);
      // Kein Treffer? Vielleicht ist es Teil einer Wendung ("given up" → "aufgegeben")
      if (!best && c.extend) {
        let ext = c.extend();
        for (let n = 0; ext && n < 2 && !st.phrase; n++, ext = ext.extend && ext.extend()) {
          const pr = await Dict.lookup(ext.word);
          if (!pr.entries.length || pr.key === st.res.key) continue;
          const r2 = Sense.rankWithTranslation(pr.entries, sent.text, here);
          const b2 = r2.entries.find(x => x.match);
          if (b2) {
            st.phrase = { word: pr.key, e: b2.e, match: b2.match };
            st.sentHtml = Sense.highlight(sent.text, r2.words, r2.idx);
          }
        }
      }
      if (ctx !== c) return;
      if (createdNow && !st.g && (here || best || st.phrase)) {
        rec.tr = here || (best ? best.match.term : st.phrase.match.term + ' (in „' + st.phrase.word + '“)');
        await Words.set(rec);
      }
    } catch (e) {
      st.err = e.message || String(e);
    }
    st.loading = false;
    if (ctx === c) renderWordBody(st);
  }

  function entryHtml(e, match, label) {
    let tr = formatTrans(e.trans);
    if (match) {
      const t = esc(match.term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      tr = tr.replace(new RegExp('(' + t + ')', 'i'), '<b>$1</b>');
    }
    return '<div class="entry' + (label ? ' best' : '') + '">' + (label ? '<div class="tag">' + label + '</div>' : '') +
      '<div class="head">' + esc(e.head) + (e.ipa ? ' <span class="ipa">' + esc(e.ipa) + '</span>' : '') + '</div>' +
      '<div class="tr">' + tr + '</div>' +
      (e.note ? '<div class="muted small">' + esc(e.note) + '</div>' : '') +
      (e.ex ? '<div class="ex">' + esc(e.ex.replace(/^"(.*?)"\s+-\s+/, '$1 → ')) + '</div>' : '') +
      '</div>';
  }

  function renderWordBody(st) {
    const html = [];
    if (st.g) html.push('<div class="entry gloss best"><div class="tag">Mein Glossar</div><div class="tr"><b>' + esc(st.g.tr) + '</b></div>' +
      (st.g.note ? '<div class="muted small">' + esc(st.g.note) + '</div>' : '') + '</div>');
    if (st.here) {
      const lbl = Settings.get('provider') === 'deepl' ? 'Bedeutung in diesem Satz' : 'Online-Übersetzung des Wortes';
      html.push('<div class="entry best"><div class="tag">' + lbl + '</div><div class="tr"><b>' + esc(st.here) + '</b></div></div>');
    }
    const best = st.ranked.find(x => x.match);
    if (best) html.push(entryHtml(best.e, best.match, st.here ? 'Passender Wörterbuch-Eintrag' : 'Passt in diesem Satz'));
    else if (st.phrase) {
      html.push(entryHtml(st.phrase.e, st.phrase.match, 'Hier Teil der Wendung „' + esc(st.phrase.word) + '“'));
      html.push('<div class="actions-row"><button class="chip" id="sh-phrase">„' + esc(st.phrase.word) + '“ als Wendung merken</button></div>');
    }

    if (st.sentHtml) html.push('<div class="ctx-box"><div class="tag">Satz auf Deutsch</div><div>' + st.sentHtml + '</div>' +
      (!best && !st.here && !st.phrase && st.ranked.length ? '<div class="muted small">Keine der Wörterbuch-Bedeutungen kommt in der Übersetzung vor – bitte am Satz orientieren.</div>' : '') + '</div>');
    else if (st.loading) html.push('<div class="muted small">Passende Bedeutung wird gesucht …</div>');
    else if (st.err) html.push('<div class="muted small">Online nicht möglich: ' + esc(st.err) + '</div>');
    else if (st.offerOnline) html.push('<div class="actions-row"><button class="chip" id="sh-ctx">Passende Bedeutung online ermitteln</button></div>');

    const rest = st.ranked.filter(x => x !== best);
    if (rest.length || best) {
      if (st.res.key !== st.key) html.push('<div class="muted small">Grundform: <b>' + esc(st.res.key) + '</b></div>');
      if ((best || st.phrase) && rest.length) html.push('<div class="muted small sub">Weitere Bedeutungen</div>');
      const LIMIT = 8;
      rest.slice(0, st.showAll ? rest.length : LIMIT).forEach(x => html.push(entryHtml(x.e, null, '')));
      if (!st.showAll && rest.length > LIMIT) html.push('<div class="actions-row"><button class="chip" id="sh-more">Alle ' + rest.length + ' Bedeutungen anzeigen</button></div>');
    } else if (!st.g && !st.here) {
      html.push('<div class="muted">' + esc(st.res.error || 'Nicht im Offline-Wörterbuch gefunden.') + '</div>');
    }
    $('sh-body').innerHTML = html.join('');
    const more = $('sh-more');
    if (more) more.onclick = () => { st.showAll = true; renderWordBody(st); };
    const ph = $('sh-phrase');
    if (ph) ph.onclick = async () => {
      const p = st.phrase;
      if (!Words.get(p.word)) {
        await Words.set({ w: p.word, st: 1, tr: p.match.term, ipa: p.e.ipa || '', ctx: st.c.sentence.slice(0, 400), book: currentBook ? currentBook.title : '' });
      }
      // Einzelwort-Eintrag entfernen, wenn er nur durch dieses Antippen entstanden ist
      if (st.createdNow) await Words.remove(st.key);
      refreshMarks();
      toast('„' + p.word + '“ gemerkt.');
      ph.disabled = true;
    };
    const btn = $('sh-ctx');
    if (btn) btn.onclick = async () => {
      if (!(await ensureOnlineAllowed())) return;
      const rec = Words.get(st.key);
      if (rec) findContext(st, rec, st.createdNow);
    };
  }

  function formatTrans(t) {
    return esc(t).replace(/&lt;([^&]*)&gt;/g, '<span class="gram">$1</span>').replace(/\[([^\]]+)\]/g, '<span class="dom">$1</span>');
  }
  function shortTrans(t) {
    return (t || '').replace(/<[^>]*>/g, '').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim().split(';')[0].slice(0, 120);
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
    // Tab-getrennt: Vorderseite nur das Wort, Rückseite Übersetzung, Lautschrift und gekürzter Satz
    const lines = Words.all().filter(r => r.st < 3).map(r => {
      const front = esc(r.w);
      const back = esc(r.tr || '') + (r.ipa ? '<br>' + esc(r.ipa) : '') +
        (r.ctx ? '<br><br><small>' + highlightIn(Cards.shortCtx(r.ctx, r.w), r.w) + '</small>' : '');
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
    $('set-cards-new').value = Settings.get('cardsNew');
    $('set-cards-say').checked = Settings.get('cardsAutoSay');
    $('set-online-default').checked = Settings.get('onlineDefault');
    $('set-provider').value = Settings.get('provider');
    $('set-mm-email').value = Settings.get('mmEmail');
    $('set-deepl-url').value = Settings.get('deeplUrl');
    $('set-deepl-secret').value = Settings.get('deeplSecret');
    providerBoxes();
    fillVoices();
    $('set-dbx-key').value = Settings.get('dbxKey');
    $('set-sync-new').checked = Settings.get('syncNew');
    renderSyncState();
    Dict.status().then(s => { $('dict-status').textContent = s.stored + ' von ' + s.total + ' Teilen offline gespeichert.'; });
    Goal.statsText().then(t => { $('stats-box').innerHTML = t; });
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(e => {
        $('storage-info').textContent = 'Belegt: ' + (e.usage / 1048576).toFixed(0) + ' MB von ca. ' + (e.quota / 1048576 / 1024).toFixed(1) + ' GB verfügbar.';
      });
    }
  }

  /* ---------- Dropbox-Anzeige ---------- */
  function timeAgo(t) {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return 'gerade eben';
    if (s < 3600) return 'vor ' + Math.round(s / 60) + ' Min.';
    return 'vor ' + Math.round(s / 3600) + ' Std.';
  }

  async function renderSyncState() {
    const conn = await Sync.connected();
    const st = Sync.status();
    $('btn-dbx-connect').hidden = conn;
    $('btn-dbx-sync').hidden = !conn;
    $('btn-dbx-disconnect').hidden = !conn;
    const last = await DB.getMeta('lastSync', 0);
    let txt = '';
    if (!conn) txt = st.state === 'error' ? st.text : 'Nicht verbunden.';
    else if (st.state === 'busy') txt = st.text;
    else if (st.state === 'error') txt = 'Fehler: ' + st.text;
    else if (st.state === 'offline') txt = st.text;
    else txt = 'Verbunden.' + (last ? ' Zuletzt abgeglichen ' + timeAgo(last) + '.' : '');
    $('dbx-status').textContent = txt;
    const ind = $('sync-ind');
    ind.hidden = !conn;
    ind.textContent = st.state === 'busy' ? '☁ …' : st.state === 'error' ? '☁ !' : st.state === 'offline' ? '☁ ✕' : '☁ ✓';
    ind.title = txt;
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
      Sync.touch(1000);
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
      currentBook.metaUpdated = Date.now();
      DB.putBook(currentBook).then(() => Sync.touch());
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
    bindSet('set-cards-new', 'cardsNew', v => Math.max(0, Math.min(50, Math.round(Number(v)) || 0)));
    bindSet('set-cards-say', 'cardsAutoSay', Boolean, 'checked');
    Cards.bind();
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

    // Dropbox
    $('btn-sync').onclick = toggleSync;
    $('sync-ind').onclick = () => Sync.run();
    bindSet('set-dbx-key', 'dbxKey', v => v.trim());
    bindSet('set-sync-new', 'syncNew', Boolean, 'checked');
    $('btn-dbx-connect').onclick = async () => {
      Settings.set('dbxKey', $('set-dbx-key').value.trim());
      try { await Sync.connect(); } catch (e) { $('dbx-status').textContent = e.message; }
    };
    $('btn-dbx-sync').onclick = () => Sync.run();
    $('btn-dbx-disconnect').onclick = async () => {
      const ok = await dialog('Dropbox trennen?', '<p>Dieses Gerät gleicht dann nicht mehr ab. Ihre Daten in der Dropbox und auf diesem Gerät bleiben erhalten.</p>',
        [{ label: 'Abbrechen', value: false }, { label: 'Trennen', value: true, primary: true }]);
      if (ok) { await Sync.disconnect(); renderSyncState(); renderLibrary(); }
    };
    Sync.onStatus(() => renderSyncState());
    document.addEventListener('sync-done', async e => {
      if (e.detail.words) { await Words.load(); refreshMarks(); if ($('view-words').classList.contains('active')) renderWords(); if ($('view-glossary').classList.contains('active')) renderGlossary(); }
      if ($('view-library').classList.contains('active')) renderLibrary();
    });
    window.addEventListener('online', () => Sync.run());

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { Goal.flush(); Sync.touch(300); }      // Lesestand sofort sichern
      else if (!currentBook) Sync.touch(500);                       // beim Zurückkehren abgleichen
    });
  }

  async function init() {
    applyLook();
    try { await Words.load(); } catch (e) { console.error(e); }
    Reader.init({ onChange: () => { updateReaderInfo(); Goal.activity(); }, onWord: span => openWord(ctxFromSpan(span)) });
    PdfView.init({ onChange: () => { updateReaderInfo(); Goal.activity(); }, onWord: c => openWord(c) });
    bind();
    try {
      if (await Sync.handleRedirect()) show('settings');
    } catch (e) { console.warn(e); }
    renderLibrary();
    renderSyncState();
    Goal.render();
    Sync.run();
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
    ['goal-lib', 'goal-reader', 'goal-words', 'goal-cards', 'goal-glossary', 'goal-settings'].forEach(id => { const el = $(id); if (el) el.innerHTML = html; });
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
