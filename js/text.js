/* LIBRIA – Textwerkzeuge: Sätze, Wörter, Grundformen, Vorlese-Filter */
'use strict';

const Text = (() => {
  // Abkürzungen, nach denen KEIN Satzende ist
  const ABBR = new Set(('mr mrs ms dr prof st jr sr vs etc e.g i.e cf fig figs al approx ca no nos vol ' +
    'eq eqs ref refs suppl jan feb mar apr jun jul aug sep sept oct nov dec inc ltd co corp dept ' +
    'univ min max resp p pp ed eds').split(' '));

  /** Teilt einen Absatz in Sätze. */
  function sentences(text) {
    const out = [];
    const re = /[.!?…]+["'”’)\]]*\s+(?=["'“‘(\[]?[A-Z0-9])/g;
    let start = 0, m;
    while ((m = re.exec(text))) {
      const end = m.index + m[0].length;
      const chunk = text.slice(start, m.index + 1);
      const lastWord = (chunk.match(/([A-Za-z.]+)\.$/) || [])[1];
      if (lastWord) {
        const lw = lastWord.toLowerCase().replace(/\.$/, '');
        if (ABBR.has(lw) || /^[a-z]$/i.test(lw)) continue; // z. B. "et al." oder Initialen "J."
      }
      out.push(text.slice(start, end).trim());
      start = end;
    }
    const rest = text.slice(start).trim();
    if (rest) out.push(rest);
    return out;
  }

  const WORD_RE = /[A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’][A-Za-z]+)*(?:-[A-Za-zÀ-ÖØ-öø-ÿ]+)*/g;

  /** Zerlegt einen Satz in Wort- und Zwischen-Tokens. */
  function tokens(sentence) {
    const out = [];
    let last = 0, m;
    WORD_RE.lastIndex = 0;
    while ((m = WORD_RE.exec(sentence))) {
      if (m.index > last) out.push({ t: sentence.slice(last, m.index), w: false });
      out.push({ t: m[0], w: true });
      last = m.index + m[0].length;
    }
    if (last < sentence.length) out.push({ t: sentence.slice(last), w: false });
    return out;
  }

  function norm(word) {
    return word.toLowerCase().replace(/’/g, "'").replace(/'s$/, '').replace(/^'+|'+$/g, '');
  }

  /** Mögliche Grundformen für die Wörterbuchsuche (einfache Regeln). */
  function lemmaCandidates(w) {
    const c = [w];
    const add = x => { if (x && x.length > 1 && !c.includes(x)) c.push(x); };
    if (w.endsWith("n't")) add(w.slice(0, -3));
    if (w.endsWith('ies')) add(w.slice(0, -3) + 'y');
    if (w.endsWith('es')) add(w.slice(0, -2));
    if (w.endsWith('s') && !w.endsWith('ss')) add(w.slice(0, -1));
    if (w.endsWith('ied')) add(w.slice(0, -3) + 'y');
    if (w.endsWith('ed')) { add(w.slice(0, -2)); add(w.slice(0, -1)); if (/(.)\1ed$/.test(w)) add(w.slice(0, -3)); }
    if (w.endsWith('ing')) { add(w.slice(0, -3)); add(w.slice(0, -3) + 'e'); if (/(.)\1ing$/.test(w)) add(w.slice(0, -4)); }
    if (w.endsWith('ly')) { add(w.slice(0, -2)); if (w.endsWith('ily')) add(w.slice(0, -3) + 'y'); }
    if (w.endsWith('er')) { add(w.slice(0, -2)); add(w.slice(0, -1)); }
    if (w.endsWith('est')) { add(w.slice(0, -3)); add(w.slice(0, -2)); }
    if (w.includes('-')) w.split('-').forEach(add);
    return c;
  }

  /** Bereitet Text zum Vorlesen auf; filtert optional Quellenangaben. */
  function forSpeech(s, skipCite) {
    let t = s;
    if (skipCite) {
      t = t.replace(/\bhttps?:\/\/\S+/gi, ' ')
        .replace(/\bwww\.\S+/gi, ' ')
        .replace(/\bdoi:\s*\S+/gi, ' ')
        .replace(/\b10\.\d{4,9}\/\S+/g, ' ')
        // [12], [3–5], [1, 4, 7]
        .replace(/\s?\[\s*\d+(?:\s*[-–,]\s*\d+)*\s*\]/g, '')
        // hochgestellte Zitatnummern nach Wort/Satzzeichen wie "disease.12,13"
        .replace(/([a-z\)\.,;])(\d{1,3}(?:[,–-]\d{1,3})+)(?=\s|$)/g, '$1')
        // (Smith et al., 2021), (Smith and Jones 2020; Lee 2019a), (see Smith 2020)
        .replace(/\s?\((?:see |e\.g\.,? |cf\. )?[A-Z][A-Za-z\-’']+(?: et al\.?| (?:and|&) [A-Z][A-Za-z\-’']+)?,? (?:19|20)\d{2}[a-z]?(?:[;,] ?(?:[A-Z][A-Za-z\-’']+(?: et al\.?| (?:and|&) [A-Z][A-Za-z\-’']+)?,? )?(?:19|20)\d{2}[a-z]?)*\)/g, '')
        // Jahreszahl in Klammern nach Autorennamen: "Jones and Lee (2019)"
        .replace(/\s?\((?:19|20)\d{2}[a-z]?\)/g, '')
        .replace(/\bet al\.,?/g, 'and colleagues');
      // Statistik lesbarer
      t = t.replace(/\bp\s*<\s*/g, 'p less than ')
        .replace(/\bp\s*>\s*/g, 'p greater than ')
        .replace(/\bp\s*=\s*/g, 'p equals ')
        .replace(/≤/g, ' less than or equal to ')
        .replace(/≥/g, ' greater than or equal to ')
        .replace(/±/g, ' plus or minus ')
        .replace(/\b95%\s*CI\b/g, '95 percent confidence interval')
        .replace(/\bCI\b/g, 'confidence interval')
        .replace(/\be\.g\./g, 'for example')
        .replace(/\bi\.e\./g, 'that is')
        .replace(/\bvs\./g, 'versus')
        .replace(/\bFig\.\s?/g, 'Figure ');
    }
    return t.replace(/\s{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  return { sentences, tokens, norm, lemmaCandidates, forSpeech, escapeHtml };
})();
