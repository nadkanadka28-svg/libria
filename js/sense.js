/* LIBRIA – Passende Bedeutung finden: Wörterbuch-Einträge nach Satzzusammenhang sortieren */
'use strict';

const Sense = (() => {
  const VERB_CUE = new Set(('had has have having was were is are am be been being will would can could should shall ' +
    'to did does do may might must not never also just often always already still').split(' '));
  const NOUN_CUE = new Set('the a an this that these those his her their my your our its some any no every each of'.split(' '));
  const ADJ_CUE = new Set('very too so quite rather more most less how'.split(' '));
  const SUBJ_CUE = new Set('i you he she it we they who which'.split(' '));

  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /** Wortart eines Eintrags aus den Grammatik-Angaben (<v>, <adj>, <masc> …). */
  function posOf(e) {
    const t = e.head + ' ' + e.trans;
    if (/<v[\s,>]/.test(t) || /<v>/.test(t)) return 'v';
    if (/<adj/.test(t)) return 'adj';
    if (/<adv/.test(t)) return 'adv';
    if (/<(masc|fem|neut|pl|n)[\s,>]/.test(t)) return 'n';
    return '';
  }

  function prevWord(sentence, word) {
    const first = word.split(/\s+/)[0];
    const m = sentence.match(new RegExp("([A-Za-z']+)[\\s,]+" + escRe(first) + '\\b', 'i'));
    return m ? m[1].toLowerCase() : '';
  }

  /** Grundsortierung ohne Internet: genaue Treffer zuerst, Abkürzungen zuletzt, Wortart aus dem Satz. */
  function rankOffline(entries, key, lemma, sentence, word) {
    const prev = prevWord(sentence || '', word || key);
    return entries.map((e, i) => {
      let s = 0;
      const base = e.head.toLowerCase().replace(/\s*\(.*$/, '').replace(/\s*<.*$/, '').trim();
      if (base === key || base === lemma) s += 2;
      if (/\(([A-Z]{2,}[a-z]?)\)/.test(e.head) && base !== key) s -= 3;   // ausgeschriebene Abkürzung
      if (/\[(jur|econ|techn|aviat|auto|comp|naut|mil|bot|zool|chem|phys|med|biol|biochem|geol|min|cook|sport|mus)\.\]/.test(e.trans)) s -= 0.5;
      const p = posOf(e);
      const w = (word || key).toLowerCase();
      if (/(ed|ing)$/.test(w) && !w.includes(' ')) s += p === 'v' ? 1 : 0;
      if (SUBJ_CUE.has(prev)) s += p === 'v' ? 2 : (p === 'n' ? -1.5 : 0);
      if (prev) {
        if (VERB_CUE.has(prev)) s += p === 'v' ? 2 : (p === 'n' ? -1 : 0);
        if (NOUN_CUE.has(prev)) s += p === 'n' ? 1.5 : (p === 'v' ? -1.5 : 0);
        if (ADJ_CUE.has(prev)) s += (p === 'adj' || p === 'adv') ? 1.5 : 0;
      }
      return { e, s, i };
    }).sort((a, b) => (b.s - a.s) || (a.i - b.i)).map(x => x.e);
  }

  /* ---------- Abgleich mit der deutschen Satzübersetzung ---------- */

  const SEP = ['zurück', 'heraus', 'herein', 'hinaus', 'weiter', 'zusammen', 'fest', 'auf', 'aus', 'ab', 'an', 'ein', 'mit',
    'nach', 'vor', 'zu', 'weg', 'her', 'hin', 'los', 'dar', 'bei', 'um', 'durch', 'über', 'unter'];

  /** Einzelne deutsche Übersetzungen aus einer Wörterbuchzeile. */
  function terms(trans) {
    return trans.split(/[;,]/).map(t => t
      .replace(/<[^>]*>/g, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/\([^)]*\)/g, ' ')
      .replace(/(^|[\s\/])(etw|jdn|jdm|jds|jd)\./gi, ' ').replace(/\//g, ' ')
      .replace(/\b(sich|etwas|jemanden|jemandem|jemand)\b/gi, ' ')
      .replace(/\s+/g, ' ').trim()
    ).filter(t => t.length >= 2 && t.split(' ').length <= 4);
  }

  function gWords(s) {
    const out = [];
    const re = /[A-Za-zÄÖÜäöüß]+/g;
    let m;
    while ((m = re.exec(s))) out.push({ w: m[0].toLowerCase(), o: m[0], a: m.index, b: m.index + m[0].length });
    return out;
  }

  const stem = w => (w.length > 5 ? w.slice(0, Math.max(4, w.length - 2)) : w);

  /** Findet ein deutsches Wort (auch gebeugt / trennbar) im Satz. Gibt Indizes der Satzwörter zurück. */
  function findWord(tw, sw) {
    tw = tw.toLowerCase();
    const st = stem(tw);
    let i = sw.findIndex(x => x.w === tw || (x.w.length >= 4 && x.w.startsWith(st) && x.w.length - st.length <= 4));
    if (i >= 0) return [i];
    // Partizip mit ge-: "gegeben", trennbar: "aufgegeben"
    const p = SEP.find(pre => tw.startsWith(pre) && tw.length - pre.length >= 4);
    const core = p ? tw.slice(p.length) : tw;
    const partStem = (p || '') + 'ge' + stem(core).slice(0, Math.max(3, stem(core).length - 1));
    i = sw.findIndex(x => x.w.startsWith(partStem));
    if (i >= 0) return [i];
    // trennbares Verb im Satz getrennt: "gibt … auf"
    if (p) {
      const coreSt = core.slice(0, Math.max(3, core.length - 3));
      const ci = sw.findIndex(x => x.w.startsWith(coreSt));
      const pi = sw.findIndex((x, k) => k > ci && x.w === p);
      if (ci >= 0 && pi > ci) return [ci, pi];
    }
    return null;
  }

  /** Welche Übersetzung eines Eintrags kommt in der Satzübersetzung vor? */
  function matchEntry(e, sw) {
    let best = null;
    for (const t of terms(e.trans)) {
      const parts = t.split(' ').filter(w => w.length >= 3 || t.split(' ').length === 1);
      if (!parts.length) continue;
      const idx = [];
      let ok = true, score = 0;
      for (const w of parts) {
        const f = findWord(w, sw);
        if (!f) { ok = false; break; }
        idx.push(...f);
        score += w.length * 2;
        // Groß-/Kleinschreibung passt (Nomen groß, Verb/Adjektiv klein) – nicht am Satzanfang
        const hit = sw[f[0]];
        if (f[0] > 0 && hit) {
          const upT = w[0] === w[0].toUpperCase() && w[0] !== w[0].toLowerCase();
          const upS = hit.o[0] === hit.o[0].toUpperCase();
          score += upT === upS ? 3 : -3;
        }
      }
      score -= t.length;   // unpassende Zusatzwörter ("zu leicht") abwerten
      if (ok && (!best || score > best.score)) best = { term: t, idx, score };
    }
    return best;
  }

  /**
   * Sortiert Einträge anhand der Satzübersetzung.
   * Ergebnis: { entries: [{ e, match }], idx: Set der Satzwort-Indizes zum Hervorheben, words }
   */
  function rankWithTranslation(entries, germanSentence, extra) {
    const sw = gWords(germanSentence);
    const scored = entries.map((e, i) => ({ e, match: matchEntry(e, sw), i }));
    // Bevorzugt: Treffer, die auch der kontextbezogenen Wortübersetzung (DeepL) entsprechen
    if (extra) {
      const xs = gWords(extra);
      scored.forEach(s => { if (s.match && xs.some(x => s.match.term.toLowerCase().includes(x.w))) s.bonus = 1; });
    }
    scored.sort((a, b) => (!!b.match - !!a.match) || ((b.bonus || 0) - (a.bonus || 0)) ||
      ((b.match ? b.match.score : 0) - (a.match ? a.match.score : 0)) || (a.i - b.i));
    const idx = new Set();
    const top = scored.find(s => s.match);
    if (top) top.match.idx.forEach(i => idx.add(i));
    return { entries: scored, idx, words: sw };
  }

  /** Satz als HTML mit hervorgehobenen Wörtern. */
  function highlight(sentence, words, idx) {
    let out = '', last = 0;
    words.forEach((w, i) => {
      if (!idx.has(i)) return;
      out += Text.escapeHtml(sentence.slice(last, w.a)) + '<mark>' + Text.escapeHtml(sentence.slice(w.a, w.b)) + '</mark>';
      last = w.b;
    });
    return out + Text.escapeHtml(sentence.slice(last));
  }

  return { rankOffline, rankWithTranslation, highlight, terms };
})();
