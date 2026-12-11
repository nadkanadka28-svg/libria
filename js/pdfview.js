/* LIBRIA – Originalansicht für PDFs: Seite als Bild, darüber unsichtbare Textebene zum Antippen */
'use strict';

const PdfView = (() => {
  let book = null, pdf = null, pageNum = 1, zoom = 1;
  let renderTask = null, renderSeq = 0;
  let pageText = '', spanStart = new WeakMap();
  let onChange = () => {}, onWord = () => {};

  const vp = () => document.getElementById('pdf-viewport');
  const host = () => document.getElementById('pdf-page');

  async function open(b, startPage) {
    book = b;
    const rec = await DB.get('files', b.id);
    if (!rec || !rec.blob) throw new Error('Die Original-PDF-Datei ist auf diesem Gerät nicht gespeichert.');
    const lib = await getPdfjs();
    const data = new Uint8Array(await rec.blob.arrayBuffer());
    pdf = await lib.getDocument({ data, isEvalSupported: false }).promise;
    pageNum = Math.max(1, Math.min(pdf.numPages, startPage || 1));
    await render();
  }

  function close() {
    if (renderTask) { try { renderTask.cancel(); } catch (e) { /* egal */ } }
    if (pdf) pdf.destroy();
    pdf = null; book = null;
    host().innerHTML = '';
  }

  async function render() {
    if (!pdf) return;
    const seq = ++renderSeq;
    const page = await pdf.getPage(pageNum);
    if (seq !== renderSeq) return;
    const v = vp();
    const avail = v.clientWidth - 16;
    const base = page.getViewport({ scale: 1 });
    const scale = (avail / base.width) * zoom;
    const viewport = page.getViewport({ scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const wrap = document.createElement('div');
    wrap.className = 'pdf-wrap';
    wrap.style.width = Math.floor(viewport.width) + 'px';
    wrap.style.height = Math.floor(viewport.height) + 'px';
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = Math.floor(viewport.width) + 'px';
    canvas.style.height = Math.floor(viewport.height) + 'px';
    const tl = document.createElement('div');
    tl.className = 'textLayer';
    tl.style.setProperty('--scale-factor', scale);
    wrap.append(canvas, tl);

    if (renderTask) { try { renderTask.cancel(); } catch (e) { /* egal */ } }
    renderTask = page.render({
      canvasContext: canvas.getContext('2d'),
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null
    });
    try { await renderTask.promise; } catch (e) { if (seq !== renderSeq) return; }
    if (seq !== renderSeq) return;

    host().innerHTML = '';
    host().appendChild(wrap);
    v.scrollTop = 0; v.scrollLeft = 0;

    const tc = await page.getTextContent();
    if (seq !== renderSeq) return;
    const task = pdfjsLib.renderTextLayer({ textContentSource: tc, container: tl, viewport, textDivs: [] });
    await task.promise;
    buildPageText(tl);

    book.pdfPage = pageNum;
    book.lastRead = book.posUpdated = Date.now();
    DB.putBook(book);
    Sync.touch();
    onChange();
  }

  /** Seitentext zusammensetzen und merken, wo jeder Textschnipsel beginnt. */
  function buildPageText(tl) {
    pageText = '';
    spanStart = new WeakMap();
    const spans = Array.from(tl.querySelectorAll('span')).filter(s => s.firstChild && s.firstChild.nodeType === 3);
    spans.forEach(s => {
      const t = s.textContent;
      if (pageText && !/\s$/.test(pageText)) {
        if (/[A-Za-z]-$/.test(pageText) && /^[a-z]/.test(t)) pageText = pageText.slice(0, -1); // Trennstrich entfernen
        else pageText += ' ';
      }
      spanStart.set(s, pageText.length);
      pageText += t;
    });
    // Positionen verschieben sich durch entfernte Trennstriche minimal – für die Satzsuche ausreichend
  }

  function caretAt(x, y) {
    if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(x, y);
      return r ? { node: r.startContainer, offset: r.startOffset } : null;
    }
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      return p ? { node: p.offsetNode, offset: p.offset } : null;
    }
    return null;
  }

  const WORDCH = /[A-Za-zÀ-ÖØ-öø-ÿ'’-]/;

  function wordAt(pos) {
    if (!WORDCH.test(pageText[pos] || '') && WORDCH.test(pageText[pos - 1] || '')) pos--;
    if (!WORDCH.test(pageText[pos] || '')) return null;
    let a = pos, b = pos;
    while (a > 0 && WORDCH.test(pageText[a - 1])) a--;
    while (b < pageText.length && WORDCH.test(pageText[b])) b++;
    let w = pageText.slice(a, b).replace(/^['’-]+|['’-]+$/g, '');
    if (!/[A-Za-z]/.test(w)) return null;
    const lead = pageText.slice(a, b).search(/[A-Za-zÀ-ÿ]/);
    return { a: a + Math.max(0, lead), b: a + Math.max(0, lead) + w.length, w };
  }

  function sentenceAround(pos) {
    const sents = Text.sentences(pageText);
    let idx = 0;
    for (const s of sents) {
      const at = pageText.indexOf(s, idx);
      if (at <= pos && pos <= at + s.length) return s;
      if (at >= 0) idx = at + s.length;
    }
    return pageText.slice(Math.max(0, pos - 120), pos + 120);
  }

  function makeCtx(range) {
    const text = pageText.slice(range.a, range.b);
    return {
      word: text,
      sentence: sentenceAround(range.a),
      extend() {
        const rest = pageText.slice(range.b);
        const m = rest.match(/^[\s,]*?([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’-]*)/);
        if (!m || /[.!?;:]/.test(rest.slice(0, m.index + m[0].length - m[1].length))) return null;
        return makeCtx({ a: range.a, b: range.b + m.index + m[0].length });
      }
    };
  }

  function bindInput() {
    const v = vp();
    let sx = 0, sy = 0, st = 0, swiped = false;
    v.addEventListener('pointerdown', e => { sx = e.clientX; sy = e.clientY; st = Date.now(); swiped = false; });
    v.addEventListener('pointerup', e => {
      if (zoom > 1.05) return; // beim Zoomen wird gescrollt, nicht geblättert
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - st < 800) {
        swiped = true;
        dx < 0 ? next() : prev();
      }
    });
    v.addEventListener('click', e => {
      if (swiped) { swiped = false; return; }
      const c = caretAt(e.clientX, e.clientY);
      if (c && c.node && c.node.nodeType === 3) {
        const span = c.node.parentElement;
        const start = spanStart.get(span);
        if (start !== undefined) {
          const r = wordAt(start + c.offset);
          if (r) { onWord(makeCtx(r)); return; }
        }
      }
      const rect = v.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width;
      if (x < 0.25) prev(); else if (x > 0.75) next();
    });
    window.addEventListener('keydown', e => {
      if (!pdf || !vp().offsetParent) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); next(); }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); prev(); }
    });
    let rt = null;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => { if (pdf && vp().offsetParent) render(); }, 250);
    });
  }

  function next() { if (pdf && pageNum < pdf.numPages) { pageNum++; render(); } }
  function prev() { if (pdf && pageNum > 1) { pageNum--; render(); } }

  return {
    init(opts) { onChange = opts.onChange; onWord = opts.onWord; bindInput(); },
    open, close, next, prev,
    zoomBy(f) { zoom = Math.max(0.6, Math.min(3, zoom * f)); render(); },
    gotoPage(p) { if (pdf) { pageNum = Math.max(1, Math.min(pdf.numPages, p)); render(); } },
    info: () => ({ page: pageNum, pages: pdf ? pdf.numPages : 0, zoom }),
    isOpen: () => !!pdf
  };
})();
