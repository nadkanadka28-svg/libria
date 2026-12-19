/* LIBRIA – Speicher (IndexedDB) und Einstellungen */
'use strict';

const DB = (() => {
  const NAME = 'libria';
  const VERSION = 2;   // 2: Speicher "meta" für Synchronisation
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('content')) db.createObjectStore('content', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('words')) db.createObjectStore('words', { keyPath: 'w' });
        if (!db.objectStoreNames.contains('glossary')) db.createObjectStore('glossary', { keyPath: 't' });
        if (!db.objectStoreNames.contains('stats')) db.createObjectStore('stats', { keyPath: 'd' });
        if (!db.objectStoreNames.contains('tcache')) db.createObjectStore('tcache', { keyPath: 'k' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
      };
      req.onblocked = () => { /* andere Tabs offen – wird nach deren Schließen fortgesetzt */ };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }

  function wrap(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function store(name, mode = 'readonly') {
    const db = await open();
    return db.transaction(name, mode).objectStore(name);
  }

  return {
    async get(name, key) { return wrap((await store(name)).get(key)); },
    async all(name) { return wrap((await store(name)).getAll()); },
    async put(name, val) { return wrap((await store(name, 'readwrite')).put(val)); },
    async del(name, key) { return wrap((await store(name, 'readwrite')).delete(key)); },
    async clear(name) { return wrap((await store(name, 'readwrite')).clear()); },
    /** Buch speichern, ohne den Upload-Status zu überschreiben, den der Abgleich inzwischen gesetzt hat. */
    async putBook(book) {
      const cur = await wrap((await store('books')).get(book.id));
      if (cur && cur.uploaded) book.uploaded = true;
      return wrap((await store('books', 'readwrite')).put(book));
    },
    /** Kleine Werte (Sync-Zustand, gelöschte Einträge) */
    async getMeta(k, def) { const r = await wrap((await store('meta')).get(k)); return r ? r.v : def; },
    async setMeta(k, v) { return wrap((await store('meta', 'readwrite')).put({ k, v })); },
    async putMany(name, vals) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(name, 'readwrite');
        const st = tx.objectStore(name);
        vals.forEach(v => st.put(v));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  };
})();

/* Einstellungen: lokal im Browser, mit sicheren Standardwerten */
const Settings = (() => {
  const KEY = 'libria.settings';
  const defaults = {
    eink: false,
    dark: false,
    font: 'serif',
    size: 20,
    lh: 1.6,
    voice: '',
    rate: 0.9,
    skipCite: true,
    goal: 15,
    cardsNew: 10,
    cardsAutoSay: true,
    onlineDefault: false,
    provider: 'mymemory',
    mmEmail: '',
    deeplUrl: '',
    deeplSecret: '',
    dbxKey: '',
    syncNew: true,
    updated: 0
  };
  let s = { ...defaults };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) s = { ...defaults, ...JSON.parse(raw) };
  } catch (e) { /* privater Modus o. Ä. – Standardwerte verwenden */ }

  return {
    get(k) { return s[k]; },
    all() { return { ...s }; },
    set(k, v) {
      s[k] = v;
      s.updated = Date.now();
      try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* ignorieren */ }
    },
    merge(obj) {
      Object.keys(defaults).forEach(k => { if (k in obj) s[k] = obj[k]; });
      try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* ignorieren */ }
    }
  };
})();

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function todayKey(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
