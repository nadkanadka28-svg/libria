/* LIBRIA – Lesemodus: Fließtext, seitenweise geblättert, Wörter antippbar */
'use strict';

const Reader = (() => {
  const vp = () => document.getElementById('flow-viewport');
  const flow = () => document.getElementById('flow');

  let book = null, content = null;
  let sec = 0, page = 0, pages = 1;
  let stride = 0;                       // Breite einer Seite inkl. Abstand
  let sectionStarts = [], totalBlocks = 1;
  let reading = false, readToken = 0;
  let onChange = () => {};
  let onWord = () => {};

  /* ---------- Rendering ---------- */

  function renderSection() {
    const s = content.sections[sec];
    const phraseIdx = Words.phraseIndex();
    const html = [];
    s.blocks.forEach((b, bi) => {
      const tag = b.h ? 'h3' : 'p';
      const parts = [];
      Text.sentences(b.t).forEach(st => {
        const toks = Text.tokens(st);
        const inner = toks.map(tk => {
          if (!tk.w) return Text.escapeHtml(tk.t);
          const k = Text.norm(tk.t);
          const m = Words.status(k);
          return '<span class="w' + (m ? ' m' + m : '') + '" data-k="' + Text.escapeHtml(k) + '">' + Text.escapeHtml(tk.t) + '</span>';
        }).join('');
        parts.push('<span class="s">' + inner + '</span>');
      });
      html.push('<' + tag + ' class="b" data-b="' + bi + '">' + parts.join(' ') + '</' + tag + '>');
    });
    flow().innerHTML = html.join('');
    if (phraseIdx.size) markPhrases(phraseIdx);
  }

  /** Gespeicherte Wendungen (z. B. "give up") im Text markieren. */
  function markPhrases(idx, root = flow()) {
    root.querySelectorAll('.s').forEach(s => {
      const ws = Array.from(s.querySelectorAll('.w'));
      ws.forEach(el => el.classList.remove('p1', 'p2'));
      for (let i = 0; i < ws.length; i++) {
        const list = idx.get(ws[i].dataset.k);
        if (!list) continue;
        for (const ph of list) {
          const n = ph.parts.length;
          let ok = i + n <= ws.length;
          for (let j = 1; ok && j < n; j++) ok = ws[i + j].dataset.k === ph.parts[j];
          if (ok && ph.status < 3) for (let j = 0; j < n; j++) ws[i + j].classList.add('p' + ph.status);
        }
      }
    });
  }

  function layout() {
    const v = vp();
    const f = flow();
    const cs = getComputedStyle(v);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const W = v.clientWidth - padL - (parseFloat(cs.paddingRight) || 0);
    const H = v.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    const gap = padL * 2;
    f.style.width = W + 'px';
    f.style.height = H + 'px';
    f.style.columnWidth = W + 'px';
    f.style.columnGap = gap + 'px';
    stride = W + gap;
    // Anzahl Seiten aus der Position des letzten Elements
    const last = f.lastElementChild;
    if (!last) { pages = 1; return; }
    f.style.transform = 'translateX(0)';
    const base = f.getBoundingClientRect().left;
    const rects = last.getClientRects();
    const r = rects[rects.length - 1];
    pages = Math.max(1, Math.floor((r.right - base - 1) / stride) + 1);
  }

  function pageOf(el) {
    const f = flow();
    const base = f.getBoundingClientRect().left;
    const r = el.getClientRects()[0] || el.getBoundingClientRect();
    return Math.max(0, Math.min(pages - 1, Math.floor((r.left - base + 2) / stride)));
  }

  function showPage(p) {
    page = Math.max(0, Math.min(pages - 1, p));
    flow().style.transform = 'translateX(' + (-page * stride) + 'px)';
    savePos();
    onChange();
  }

  /** Erster Absatz, der auf der aktuellen Seite sichtbar ist. */
  function firstBlockOnPage() {
    const f = flow();
    const base = f.getBoundingClientRect().left;
    const blocks = f.children;
    for (let i = 0; i < blocks.length; i++) {
      const rs = blocks[i].getClientRects();
      for (const r of rs) {
        const p = Math.floor((r.left - base + 2) / stride);
        if (p === page) return i;
        if (p > page) return Math.max(0, i - 1);
      }
    }
    return 0;
  }

  let saveTimer = null;
  function savePos() {
    if (!book) return;
    const b = firstBlockOnPage();
    book.pos = { s: sec, b };
    book.progress = (sectionStarts[sec] + b) / totalBlocks;
    book.lastRead = Date.now();
    const blk = content.sections[sec].blocks[b];
    if (blk && blk.pg) book.pdfPage = blk.pg;
    book.posUpdated = Date.now();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { if (book) { DB.putBook(book); Sync.touch(); } }, 400);
  }

  function gotoBlock(s, b) {
    sec = Math.max(0, Math.min(content.sections.length - 1, s));
    renderSection();
    layout();
    const el = flow().children[b];
    showPage(el ? pageOf(el) : 0);
  }

  /* ---------- Blättern ---------- */

  function next() {
    if (page < pages - 1) showPage(page + 1);
    else if (sec < content.sections.length - 1) { sec++; renderSection(); layout(); showPage(0); }
    else App.toast('Ende des Buches erreicht.');
  }

  function prev() {
    if (page > 0) showPage(page - 1);
    else if (sec > 0) { sec--; renderSection(); layout(); showPage(pages - 1); }
  }

  /* ---------- Vorlesen ---------- */

  async function readFrom(sentenceEl) {
    stopReading();
    reading = true;
    const token = ++readToken;
    onChange();
    let cur = sentenceEl || firstSentenceOnPage();
    while (reading && token === readToken) {
      if (!cur) {
        if (sec >= content.sections.length - 1) break;
        sec++; renderSection(); layout(); showPage(0);
        cur = flow().querySelector('.s');
        if (!cur) break;
      }
      flow().querySelectorAll('.speaking').forEach(e => e.classList.remove('speaking'));
      cur.classList.add('speaking');
      const p = pageOf(cur);
      if (p !== page) showPage(p);
      const text = Text.forSpeech(cur.textContent, Settings.get('skipCite'));
      if (text && /[A-Za-z0-9]/.test(text)) {
        const ok = await TTS.speak(text);
        if (!ok && token === readToken && !TTS.available) break;
      }
      if (token !== readToken) return;
      cur = nextSentence(cur);
    }
    if (token === readToken) stopReading();
  }

  function nextSentence(el) {
    const all = Array.from(flow().querySelectorAll('.s'));
    const i = all.indexOf(el);
    return i >= 0 && i + 1 < all.length ? all[i + 1] : null;
  }

  function firstSentenceOnPage() {
    const all = flow().querySelectorAll('.s');
    for (const s of all) if (pageOf(s) >= page) return s;
    return all[0] || null;
  }

  function stopReading() {
    reading = false;
    readToken++;
    TTS.stop();
    const f = flow();
    if (f) f.querySelectorAll('.speaking').forEach(e => e.classList.remove('speaking'));
    onChange();
  }

  /* ---------- Eingaben ---------- */

  function bindInput() {
    const v = vp();
    let sx = 0, sy = 0, st = 0, moved = false;
    v.addEventListener('pointerdown', e => { sx = e.clientX; sy = e.clientY; st = Date.now(); moved = false; });
    v.addEventListener('pointerup', e => {
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - st < 800) {
        moved = true;
        dx < 0 ? next() : prev();
      }
    });
    v.addEventListener('click', e => {
      if (moved) { moved = false; return; }
      const sel = window.getSelection();
      if (sel && sel.toString().length > 1) return;
      const w = e.target.closest && e.target.closest('.w');
      if (w) { onWord(w); return; }
      const rect = v.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width;
      if (x < 0.3) prev(); else if (x > 0.7) next();
    });
    window.addEventListener('keydown', e => {
      if (!document.getElementById('view-reader').classList.contains('active')) return;
      if (!document.getElementById('flow-viewport').offsetParent) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); next(); }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); prev(); }
    });
    let rt = null;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => { if (book && vp().offsetParent) relayout(); }, 200);
    });
  }

  function relayout() {
    const b = book && book.pos ? book.pos.b : 0;
    layout();
    const el = flow().children[b];
    showPage(el ? pageOf(el) : 0);
  }

  return {
    init(opts) { onChange = opts.onChange; onWord = opts.onWord; bindInput(); },
    open(b, c) {
      book = b; content = c;
      sectionStarts = []; let acc = 0;
      content.sections.forEach(s => { sectionStarts.push(acc); acc += s.blocks.length; });
      totalBlocks = Math.max(1, acc);
      const pos = book.pos || { s: 0, b: 0 };
      gotoBlock(pos.s || 0, pos.b || 0);
    },
    close() { stopReading(); book = null; content = null; flow().innerHTML = ''; },
    relayout,
    next, prev, gotoBlock,
    gotoPdfPage(pg) {
      for (let s = 0; s < content.sections.length; s++) {
        const bl = content.sections[s].blocks;
        const i = bl.findIndex(b => b.pg >= pg);
        if (i >= 0) { gotoBlock(s, i); return; }
      }
    },
    sections: () => (content ? content.sections.map(s => s.title) : []),
    info: () => ({ sec, secCount: content ? content.sections.length : 0, page, pages, progress: book ? book.progress || 0 : 0, reading }),
    readFrom, stopReading,
    isReading: () => reading,
    refreshMarks() {
      // Markierungen nach Änderung neu setzen, ohne neu zu layouten
      flow().querySelectorAll('.w').forEach(el => {
        el.classList.remove('m1', 'm2', 'm3');
        const m = Words.status(el.dataset.k);
        if (m) el.classList.add('m' + m);
      });
      markPhrases(Words.phraseIndex());
    }
  };
})();
