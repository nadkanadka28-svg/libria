/* LIBRIA – Import von EPUB, PDF und TXT in ein einheitliches Textmodell
 *
 * Inhalt:  { id, sections: [ { title, blocks: [ { t: Text, h: Überschrift?, pg: PDF-Seite } ] } ] }
 */
'use strict';

const PDFLIB_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
let pdfReady = null;

/** PDF.js mit Worker starten (Worker muss als Blob geladen werden, da er von einem CDN kommt). */
function getPdfjs() {
  if (pdfReady) return pdfReady;
  pdfReady = (async () => {
    if (!window.pdfjsLib) throw new Error('PDF-Bibliothek konnte nicht geladen werden. Bitte einmal mit Internetverbindung öffnen.');
    try {
      const res = await fetch(PDFLIB_WORKER);
      const code = await res.text();
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      pdfjsLib.GlobalWorkerOptions.workerSrc = url;
    } catch (e) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = PDFLIB_WORKER;
    }
    return pdfjsLib;
  })();
  return pdfReady;
}

const MAX_SECTION_CHARS = 45000;

function splitLargeSections(sections) {
  const out = [];
  for (const s of sections) {
    let cur = { title: s.title, blocks: [] }, size = 0, part = 1;
    for (const b of s.blocks) {
      if (size > MAX_SECTION_CHARS && !b.h) {
        out.push(cur);
        part++;
        cur = { title: s.title + ' (Teil ' + part + ')', blocks: [] };
        size = 0;
      }
      cur.blocks.push(b);
      size += b.t.length;
    }
    if (cur.blocks.length) out.push(cur);
  }
  return out.filter(s => s.blocks.length);
}

const Importers = {

  /* ------------------------------ TXT ------------------------------ */
  async txt(file) {
    const text = (await file.text()).replace(/\r\n?/g, '\n');
    const paras = text.split(/\n\s*\n/).map(p => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
    const blocks = paras.map(t => ({ t, h: t.length < 60 && /^(chapter|part|book|prologue|epilogue)\b/i.test(t) }));
    return {
      meta: { title: file.name.replace(/\.txt$/i, ''), author: '' },
      sections: splitLargeSections([{ title: 'Text', blocks }])
    };
  },

  /* ------------------------------ EPUB ------------------------------ */
  async epub(file, progress) {
    if (!window.JSZip) throw new Error('EPUB-Bibliothek konnte nicht geladen werden. Bitte einmal mit Internetverbindung öffnen.');
    const zip = await JSZip.loadAsync(file);
    const read = async p => {
      const f = zip.file(p) || zip.file(decodeURIComponent(p));
      return f ? f.async('string') : null;
    };
    const parser = new DOMParser();
    const container = await read('META-INF/container.xml');
    if (!container) throw new Error('Keine gültige EPUB-Datei (container.xml fehlt).');
    const opfPath = parser.parseFromString(container, 'application/xml')
      .querySelector('rootfile').getAttribute('full-path');
    const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
    const opf = parser.parseFromString(await read(opfPath), 'application/xml');

    const pick = sel => { const el = opf.getElementsByTagNameNS('*', sel)[0]; return el ? el.textContent.trim() : ''; };
    const meta = { title: pick('title') || file.name.replace(/\.epub$/i, ''), author: pick('creator') };

    // Kopierschutz erkennen: verschlüsselte Dateien, die keine Schriftarten sind
    const enc = await read('META-INF/encryption.xml');
    if (enc) {
      const uris = Array.from(parser.parseFromString(enc, 'application/xml').getElementsByTagNameNS('*', 'CipherReference'))
        .map(c => c.getAttribute('URI') || '');
      if (uris.some(u => !/\.(otf|ttf|woff2?)$/i.test(u))) {
        throw new Error('Dieses E-Book ist kopiergeschützt (DRM) und kann nicht geöffnet werden.');
      }
    }

    const manifest = {};
    Array.from(opf.getElementsByTagNameNS('*', 'item')).forEach(it => {
      manifest[it.getAttribute('id')] = { href: it.getAttribute('href'), type: it.getAttribute('media-type'), props: it.getAttribute('properties') || '' };
    });

    // Kapitelnamen aus dem Inhaltsverzeichnis (EPUB 3 nav oder EPUB 2 ncx)
    const tocTitles = {};
    try {
      const navItem = Object.values(manifest).find(m => m.props.includes('nav'));
      const ncxItem = Object.values(manifest).find(m => m.type === 'application/x-dtbncx+xml');
      if (navItem) {
        const nav = parser.parseFromString(await read(base + navItem.href), 'application/xhtml+xml');
        nav.querySelectorAll('a[href]').forEach(a => {
          const href = a.getAttribute('href').split('#')[0];
          if (href && !tocTitles[href]) tocTitles[href] = a.textContent.trim();
        });
      } else if (ncxItem) {
        const ncx = parser.parseFromString(await read(base + ncxItem.href), 'application/xml');
        Array.from(ncx.getElementsByTagNameNS('*', 'navPoint')).forEach(np => {
          const label = np.getElementsByTagNameNS('*', 'text')[0];
          const content = np.getElementsByTagNameNS('*', 'content')[0];
          if (label && content) {
            const href = content.getAttribute('src').split('#')[0];
            if (!tocTitles[href]) tocTitles[href] = label.textContent.trim();
          }
        });
      }
    } catch (e) { /* Inhaltsverzeichnis optional */ }

    const spine = Array.from(opf.getElementsByTagNameNS('*', 'itemref')).map(r => manifest[r.getAttribute('idref')]).filter(Boolean);
    const sections = [];
    const BLOCK_SEL = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,dt,dd,figcaption,td';
    for (let i = 0; i < spine.length; i++) {
      progress && progress(Math.round((i / spine.length) * 100));
      const item = spine[i];
      if (!/html|xml/.test(item.type || 'html')) continue;
      const src = await read(base + item.href);
      if (!src) continue;
      let doc = parser.parseFromString(src, 'application/xhtml+xml');
      if (doc.getElementsByTagName('parsererror').length) doc = parser.parseFromString(src, 'text/html');
      const body = doc.body || doc.getElementsByTagName('body')[0];
      if (!body) continue;
      const els = Array.from(body.querySelectorAll(BLOCK_SEL)).filter(el => !el.parentElement.closest(BLOCK_SEL.replace(/,?td/, '')));
      let blocks = els.map(el => ({
        t: el.textContent.replace(/\s+/g, ' ').trim(),
        h: /^h[1-6]$/i.test(el.tagName)
      })).filter(b => b.t);
      if (!blocks.length) {
        const raw = body.textContent.replace(/[ \t]+/g, ' ').split(/\n\s*\n/).map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
        blocks = raw.map(t => ({ t, h: false }));
      }
      if (!blocks.length) continue;
      const firstHead = blocks.find(b => b.h);
      const title = tocTitles[item.href] || (firstHead && firstHead.t.slice(0, 80)) || ('Abschnitt ' + (sections.length + 1));
      sections.push({ title, blocks });
    }
    if (!sections.length) throw new Error('In dieser EPUB-Datei wurde kein Text gefunden.');
    return { meta, sections: splitLargeSections(sections) };
  },

  /* ------------------------------ PDF ------------------------------ */
  async pdf(file, progress) {
    const lib = await getPdfjs();
    const data = new Uint8Array(await file.arrayBuffer());
    let pdf;
    try {
      pdf = await lib.getDocument({ data, isEvalSupported: false }).promise;
    } catch (e) {
      if (e && e.name === 'PasswordException') throw new Error('Dieses PDF ist passwortgeschützt.');
      throw new Error('Das PDF konnte nicht gelesen werden (' + (e.message || e) + ').');
    }
    const n = pdf.numPages;
    const pagesFrags = [];
    let textChars = 0;

    for (let p = 1; p <= n; p++) {
      progress && progress(Math.round((p / n) * 90));
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      pagesFrags.push(PdfLayout.pageFragments(tc.items, vp.width, vp.height, p));
      textChars += tc.items.reduce((a, it) => a + (it.str ? it.str.length : 0), 0);
      page.cleanup();
      if (p % 5 === 0) await new Promise(r => setTimeout(r, 0)); // Oberfläche reaktionsfähig halten
    }
    if (textChars < n * 20) {
      throw new Error('Dieses PDF enthält kaum auswählbaren Text (vermutlich ein Scan). Bitte vorher mit Texterkennung (OCR) umwandeln.');
    }

    const blocks = PdfLayout.buildBlocks(pagesFrags);

    // Abschnitte: aus dem PDF-Inhaltsverzeichnis, sonst alle 10 Seiten
    let marks = [];
    try {
      const outline = await pdf.getOutline();
      if (outline && outline.length) {
        let items = outline;
        if (items.length < 3) items = outline.flatMap(o => [o, ...(o.items || [])]);
        for (const o of items) {
          let dest = o.dest;
          if (typeof dest === 'string') dest = await pdf.getDestination(dest);
          if (Array.isArray(dest) && dest[0]) {
            const idx = typeof dest[0] === 'object' ? await pdf.getPageIndex(dest[0]) : dest[0];
            marks.push({ pg: idx + 1, title: (o.title || '').trim() });
          }
        }
        marks = marks.filter((m, i, a) => m.title && (i === 0 || m.pg !== a[i - 1].pg)).sort((a, b) => a.pg - b.pg);
      }
    } catch (e) { marks = []; }
    if (marks.length < 2) {
      marks = [];
      for (let p = 1; p <= n; p += 10) marks.push({ pg: p, title: 'Seiten ' + p + '–' + Math.min(n, p + 9) });
    } else if (marks[0].pg > 1) {
      marks.unshift({ pg: 1, title: 'Anfang' });
    }
    const sections = marks.map(m => ({ title: m.title, blocks: [] }));
    for (const b of blocks) {
      let k = 0;
      while (k + 1 < marks.length && marks[k + 1].pg <= b.pg) k++;
      sections[k].blocks.push(b);
    }

    let title = '';
    try {
      const md = await pdf.getMetadata();
      title = (md && md.info && md.info.Title || '').trim();
    } catch (e) { /* ohne Metadaten */ }
    if (!title || /^(microsoft|untitled|document|\d+$)|\.(docx?|pdf|tex|indd)$/i.test(title)) title = file.name.replace(/\.pdf$/i, '');
    progress && progress(100);
    pdf.destroy();
    return { meta: { title, author: '', pages: n }, sections: splitLargeSections(sections.filter(s => s.blocks.length)) };
  }
};

/* ---------- PDF-Layout: Zeilen, Spalten, Kopf-/Fußzeilen, Absätze ---------- */
const PdfLayout = {

  pageFragments(items, W, H, pg) {
    const its = items.filter(it => it.str && it.str.trim()).map(it => {
      const [a, b, c, d, e, f] = it.transform;
      const size = Math.hypot(c, d) || Math.abs(it.height) || 10;
      return { s: it.str, x: e, y: f, w: it.width, size };
    });
    // in Zeilen gruppieren
    its.sort((A, B) => (B.y - A.y) || (A.x - B.x));
    const rows = [];
    for (const it of its) {
      const r = rows.find(r => Math.abs(r.y - it.y) < Math.min(r.size, it.size) * 0.45);
      if (r) { r.items.push(it); r.size = Math.max(r.size, it.size); } else rows.push({ y: it.y, size: it.size, items: [it] });
    }
    // Zeilen bei großen Lücken in Fragmente teilen (z. B. zwei Spalten)
    const frags = [];
    for (const r of rows) {
      r.items.sort((A, B) => A.x - B.x);
      let cur = null;
      for (const it of r.items) {
        if (cur) {
          const gap = it.x - cur.x1;
          const crossesMiddle = cur.x1 < W * 0.53 && it.x > W * 0.47 && gap > it.size * 0.6;
          if (gap > Math.max(it.size * 1.6, 8) || crossesMiddle) { frags.push(cur); cur = null; }
          else {
            const needSpace = gap > it.size * 0.12 && !/\s$/.test(cur.t) && !/^\s/.test(it.s);
            cur.t += (needSpace ? ' ' : '') + it.s;
            cur.x1 = Math.max(cur.x1, it.x + it.w);
            continue;
          }
        }
        cur = { t: it.s, x0: it.x, x1: it.x + it.w, y: r.y, size: r.size, pg };
      }
      if (cur) frags.push(cur);
    }
    frags.forEach(f => { f.t = f.t.normalize('NFKC').replace(/\s+/g, ' ').trim(); });

    // Spalten erkennen: Wo beginnen Textzeilen in der rechten Seitenhälfte? (= Spaltengrenze)
    const rightStarts = frags.filter(f => f.x0 > W * 0.38 && f.x0 < W * 0.65 && f.t.length > 25).map(f => f.x0).sort((a, b) => a - b);
    const split = rightStarts.length >= 5 ? rightStarts[Math.floor(rightStarts.length * 0.1)] : W / 2;
    const tol = 3;
    frags.forEach(f => { f.col = f.x1 <= split + tol ? 'L' : (f.x0 >= split - tol ? 'R' : 'F'); });
    const nL = frags.filter(f => f.col === 'L' && f.t.length > 25).length;
    const nR = frags.filter(f => f.col === 'R' && f.t.length > 25).length;
    let ordered;
    if (nL >= 5 && nR >= 5) {
      ordered = [];
      let L = [], R = [];
      const flush = () => { ordered.push(...L, ...R); L = []; R = []; };
      for (const f of frags) { // bereits von oben nach unten sortiert
        if (f.col === 'F') { flush(); ordered.push(f); } else (f.col === 'L' ? L : R).push(f);
      }
      flush();
    } else {
      ordered = frags.slice();
      ordered.forEach(f => { f.col = 'F'; });
    }
    return { W, H, frags: ordered };
  },

  buildBlocks(pages) {
    // Kopf- und Fußzeilen finden (wiederholen sich auf vielen Seiten)
    const key = t => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ');
    const edgeCount = {};
    pages.forEach(p => {
      const seen = new Set();
      p.frags.forEach(f => {
        if (f.y > p.H * 0.92 || f.y < p.H * 0.08) {
          const k = key(f.t);
          if (!seen.has(k)) { seen.add(k); edgeCount[k] = (edgeCount[k] || 0) + 1; }
        }
      });
    });
    const repeatMin = Math.max(3, Math.floor(pages.length * 0.25));
    const isNoise = (f, p) => {
      if (!(f.y > p.H * 0.92 || f.y < p.H * 0.08)) return false;
      if (/^(page\s*)?[\divxlc]+(\s*(of|\/)\s*\d+)?$/i.test(f.t)) return true;
      return edgeCount[key(f.t)] >= repeatMin;
    };

    // typische Textgröße
    const sizes = [];
    pages.forEach(p => p.frags.forEach(f => { if (f.t.length > 30) sizes.push(Math.round(f.size * 2) / 2); }));
    sizes.sort((a, b) => a - b);
    const body = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 10;

    const blocks = [];
    let cur = null, prev = null;
    const push = () => { if (cur && cur.t.trim()) blocks.push({ t: cur.t.trim(), h: cur.h || undefined, pg: cur.pg }); cur = null; };

    for (const p of pages) {
      // Spaltenbreite für "kurze Zeile"-Erkennung
      for (const f of p.frags) {
        if (isNoise(f, p)) continue;
        const isHead = f.size > body * 1.18 && f.t.length < 200;
        let newPara = !cur;
        if (cur) {
          if (isHead !== !!cur.h) newPara = true;
          else if (isHead) newPara = prev.pg !== f.pg || (prev.y - f.y) > prev.size * 2;
          else {
            const sameFlow = prev.pg === f.pg && f.y < prev.y;
            const vgap = sameFlow ? prev.y - f.y : 0;
            const prevEnds = /[.!?:;"”)\]]$/.test(prev.t);
            const colW = prev.col === 'F' ? p.W * 0.8 : p.W * 0.38;
            const prevShort = (prev.x1 - prev.x0) < colW * 0.82;
            if (sameFlow && vgap > prev.size * 1.75) newPara = true;
            else if (prevEnds && prevShort) newPara = true;
            else if (sameFlow && f.x0 - prev.x0 > f.size * 1.2 && prevEnds && prev.col === f.col) newPara = true; // Einzug
          }
        }
        if (newPara) {
          push();
          cur = { t: f.t, h: isHead, pg: f.pg };
        } else {
          if (/[A-Za-z]-$/.test(cur.t) && /^[a-z]/.test(f.t)) cur.t = cur.t.slice(0, -1) + f.t;
          else cur.t += ' ' + f.t;
        }
        prev = f;
      }
    }
    push();
    // sehr kurze Überschriften-Fragmente zusammenführen
    return blocks;
  }
};
