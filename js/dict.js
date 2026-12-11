/* LIBRIA – Offline-Wörterbuch (FreeDict eng-deu, in Buchstaben-Dateien aufgeteilt) */
'use strict';

const Dict = (() => {
  const CACHE = 'lf-dict-v2';
  const SHARDS = '0abcdefghijklmnopqrstuvwxyz'.split('');   // "0" = Stichwörter, die nicht mit a–z beginnen
  const mem = new Map();          // Buchstabe -> Text (max. 4 im Speicher)
  const loading = new Map();

  function shardOf(key) {
    const c = key[0];
    return c >= 'a' && c <= 'z' ? c : '0';
  }
  const urlOf = s => 'dict/' + s + '.txt';

  async function fetchShard(s) {
    const url = urlOf(s);
    let res = null;
    if ('caches' in window) {
      try {
        const cache = await caches.open(CACHE);
        res = await cache.match(url);
        if (!res) {
          const net = await fetch(url);
          if (!net.ok) throw new Error('HTTP ' + net.status);
          await cache.put(url, net.clone());
          res = net;
        }
      } catch (e) { res = null; }
    }
    if (!res) res = await fetch(url);
    if (!res.ok) throw new Error('Wörterbuch nicht erreichbar');
    return res.text();
  }

  async function shard(s) {
    if (mem.has(s)) { const t = mem.get(s); mem.delete(s); mem.set(s, t); return t; }
    if (!loading.has(s)) {
      loading.set(s, fetchShard(s).then(t => {
        mem.set(s, t);
        while (mem.size > 4) mem.delete(mem.keys().next().value);
        loading.delete(s);
        return t;
      }, e => { loading.delete(s); throw e; }));
    }
    return loading.get(s);
  }

  function parseEntry(raw) {
    const [head, trans, note, ex] = raw.split('\u001f');
    const ipa = (head.match(/\/[^/]+\//) || [''])[0];
    const headword = head.replace(/\s*\/[^/]+\//g, '').replace(/\s*<>/g, '').trim();
    return { head: headword, ipa, trans: trans || '', note: note || '', ex: ex || '' };
  }

  /** Exakter Eintrag für einen (kleingeschriebenen) Schlüssel. */
  async function exact(key) {
    const text = await shard(shardOf(key));
    const i = text.indexOf('\n' + key + '\t');
    if (i < 0) return null;
    const start = i + key.length + 2;
    const end = text.indexOf('\n', start);
    return text.slice(start, end < 0 ? undefined : end).split('\u001e').map(parseEntry);
  }

  /** Sucht ein Wort inkl. einfacher Grundform-Regeln. */
  async function lookup(surface) {
    const w = Text.norm(surface);
    let cands = Text.lemmaCandidates(w);
    if (w.includes(' ')) {
      // Wendung: erstes Wort in die Grundform bringen ("ran out of" → "run out of")
      const [first, ...rest] = w.split(' ');
      const tail = ' ' + rest.join(' ');
      cands = [w, ...Text.lemmaCandidates(first).slice(1).map(c => c + tail)];
      try {
        const fe = await exact(first);
        if (fe) fe.forEach(e => {
          const base = (e.head.match(/^([a-z'-]+) \(/i) || [])[1];
          if (base && !cands.includes(base.toLowerCase() + tail)) cands.push(base.toLowerCase() + tail);
        });
      } catch (e) { /* offline – nur einfache Regeln */ }
      // zuletzt: ohne das letzte Wort ("run out of" → "run out")
      cands.slice().forEach(c => {
        const p = c.split(' ');
        if (p.length > 2) { const s = p.slice(0, -1).join(' '); if (!cands.includes(s)) cands.push(s); }
      });
    }
    let found = null;
    for (const c of cands) {
      try {
        const entries = await exact(c);
        if (entries && entries.length) { found = { key: c, entries }; break; }
      } catch (e) {
        return { key: w, entries: [], error: 'Wörterbuch nicht verfügbar (offline und noch nicht gespeichert).' };
      }
    }
    if (!found) return { key: w, entries: [] };

    // Bei Einzelwörtern auch die Grundform dazunehmen ("runs" → "run", "given" → "give"),
    // damit alle Bedeutungen zur Auswahl stehen.
    if (!w.includes(' ')) {
      const more = cands.slice(cands.indexOf(found.key) + 1);
      found.entries.forEach(e => {
        const base = (e.head.match(/^([a-z'-]+) \(/i) || [])[1];
        if (base && base.toLowerCase() !== found.key && !more.includes(base.toLowerCase())) more.unshift(base.toLowerCase());
      });
      const seen = new Set(found.entries.map(e => e.head + '|' + e.trans));
      for (const c of more.slice(0, 3)) {
        let es = null;
        try { es = await exact(c); } catch (e) { es = null; }
        if (!es) continue;
        es.forEach(e => {
          const k = e.head + '|' + e.trans;
          if (!seen.has(k) && found.entries.length < 70) { seen.add(k); found.entries.push(e); }
        });
      }
    }
    return found;
  }

  /** Lädt alle Teile in den Offline-Speicher. */
  async function downloadAll(onProgress) {
    if (!('caches' in window)) throw new Error('Dieser Browser unterstützt keinen Offline-Speicher.');
    const cache = await caches.open(CACHE);
    let done = 0;
    for (const s of SHARDS) {
      const url = urlOf(s);
      if (!(await cache.match(url))) {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error('Download fehlgeschlagen (' + url + ')');
        await cache.put(url, res);
      }
      done++;
      onProgress && onProgress(done, SHARDS.length);
    }
  }

  async function status() {
    if (!('caches' in window)) return { stored: 0, total: SHARDS.length };
    const cache = await caches.open(CACHE);
    const keys = await cache.keys();
    return { stored: keys.length, total: SHARDS.length };
  }

  return { lookup, exact, downloadAll, status };
})();
