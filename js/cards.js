/* LIBRIA – Lernkarten mit wachsenden Wiederholungsabständen
 *
 * Karten sind die gesammelten Wörter mit Status „Neu“ (1) oder „Lerne“ (2).
 * „Kann ich“ setzt Status 3 – das Wort verschwindet aus den Karten.
 * Der Lernstand steht direkt am Wort (due, ivl, ease, streak, lapses) und wird
 * deshalb automatisch mit Dropbox abgeglichen.
 */
'use strict';

const Cards = (() => {
  const DAY = 86400000;
  const CHUNK = 20;              // Karten pro Runde
  let queue = [], cur = null, shown = 0, recUrl = '', active = false;

  /* ---------------- Planung ---------------- */

  function startOfDay(t = Date.now()) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
  const isCard = r => r.st === 1 || r.st === 2;

  /** Nächster Abstand in Tagen je Bewertung (0 = noch in dieser Runde wiederholen). */
  function nextIvl(r, g) {
    const ivl = r.ivl || 0, ease = r.ease || 2.5;
    if (g === 'again') return 0;
    if (g === 'hard') return ivl ? Math.max(1, Math.round(ivl * 1.2)) : 1;
    if (!ivl) return 1;
    if (ivl === 1) return 3;
    return Math.max(ivl + 1, Math.round(ivl * ease));
  }

  function ivlLabel(d) {
    if (!d) return 'gleich';
    if (d < 30) return d + ' T';
    if (d < 365) return Math.round(d / 30) + ' Mon';
    return (d / 365).toFixed(1).replace('.0', '') + ' J';
  }

  async function newToday() {
    const m = await DB.getMeta('cards:new', { d: 0, n: 0 });
    return m.d === startOfDay() ? m.n : 0;
  }
  async function countNew() {
    const n = await newToday();
    await DB.setMeta('cards:new', { d: startOfDay(), n: n + 1 });
  }

  async function counts() {
    const now = Date.now();
    const all = Words.all().filter(isCard);
    const due = all.filter(r => r.due && r.due <= now).length;
    const fresh = all.filter(r => !r.due).length;
    const left = Math.max(0, (Number(Settings.get('cardsNew')) || 0) - await newToday());
    return { due, fresh, newNow: Math.min(fresh, left), total: all.length };
  }

  async function buildQueue() {
    const now = Date.now();
    const all = Words.all().filter(isCard);
    const due = all.filter(r => r.due && r.due <= now).sort((a, b) => a.due - b.due);
    const left = Math.max(0, (Number(Settings.get('cardsNew')) || 0) - await newToday());
    const fresh = all.filter(r => !r.due).sort((a, b) => (a.added || 0) - (b.added || 0)).slice(0, left);
    // neue Karten zwischen die Wiederholungen mischen
    const q = [];
    let i = 0, j = 0;
    while ((i < due.length || j < fresh.length) && q.length < CHUNK) {
      if (i < due.length) q.push(due[i++].w);
      if (i < due.length && q.length < CHUNK) q.push(due[i++].w);
      if (j < fresh.length && q.length < CHUNK) q.push(fresh[j++].w);
    }
    return q;
  }

  async function grade(g) {
    const r = Words.get(cur);
    if (!r) return next();
    const wasNew = !r.due;
    const d = nextIvl(r, g);
    r.ease = Math.max(1.3, Math.min(3, (r.ease || 2.5) + (g === 'again' ? -0.2 : g === 'hard' ? -0.15 : 0.05)));
    r.ivl = d;
    if (g === 'again') {
      r.lapses = (r.lapses || 0) + 1;
      r.streak = 0;
      r.due = Date.now() + 10 * 60000;
      queue.splice(Math.min(3, queue.length), 0, r.w);   // in dieser Runde nochmal
    } else {
      r.streak = g === 'good' ? (r.streak || 0) + 1 : 0;
      r.due = startOfDay() + d * DAY + 3 * 3600000;       // ab 3 Uhr am Fälligkeitstag
    }
    r.reviewed = Date.now();
    if (r.st === 1) r.st = 2;
    await Words.set(r);
    if (wasNew) await countNew();
    Goal.activity();
    if (g !== 'again') shown++;
    next();
  }

  /* ---------------- Anzeige ---------------- */

  const $ = id => document.getElementById(id);
  const esc = s => Text.escapeHtml(s == null ? '' : s);

  function shortCtx(text, w) {
    if (!text) return '';
    const toks = text.split(/\s+/);
    const first = w.split(' ')[0].toLowerCase();
    let at = toks.findIndex(t => t.toLowerCase().replace(/^[^a-z]+/, '').startsWith(first));
    if (at < 0) at = 0;
    const from = Math.max(0, at - 8), to = Math.min(toks.length, at + w.split(' ').length + 8);
    return (from > 0 ? '… ' : '') + toks.slice(from, to).join(' ') + (to < toks.length ? ' …' : '');
  }

  function highlight(text, w) {
    const e = esc(text);
    const re = new RegExp('\\b(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+') + '\\w*)', 'i');
    return e.replace(re, '<mark>$1</mark>');
  }

  async function translationOf(r) {
    if (r.tr) return r.tr;
    try {
      const g = Words.gloss(r.w);
      if (g && g.tr) return g.tr;
      const res = await Dict.lookup(r.w);
      const sorted = res.entries && res.entries.length && typeof Sense !== 'undefined'
        ? Sense.rankOffline(res.entries, r.w, res.key, r.ctx || '', r.w) : (res.entries || []);
      const e = sorted[0];
      if (e) return (e.trans || '').replace(/<[^>]*>/g, '').replace(/\b(jdn|jdm|jds|etw)\.(\/)?/g, '').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim().split(';')[0];
    } catch (e) { /* ohne */ }
    return '';
  }

  function say(slow) { if (cur) TTS.speak(cur, slow ? { rate: 0.55 } : undefined); }

  async function renderInfo() {
    const c = await counts();
    $('cards-info').textContent = c.total
      ? 'Heute: ' + c.due + ' zu wiederholen · ' + c.newNow + ' neu' + (c.fresh > c.newNow ? ' (' + c.fresh + ' neue warten)' : '')
      : '';
  }

  function showCard() {
    const r = Words.get(cur);
    $('cards-done').hidden = true;
    $('card').hidden = false;
    $('card-word').textContent = r.w;
    $('card-ctx').hidden = true;
    $('card-ctx').innerHTML = r.ctx ? highlight(shortCtx(r.ctx, r.w), r.w) : '';
    $('card-hint').hidden = !r.ctx;
    $('card-back').hidden = true;
    $('card-show').hidden = false;
    $('card-grade').hidden = true;
    $('card-more').hidden = true;
    $('card-new').hidden = !!r.due;
    $('card-progress').textContent = 'Karte ' + (shown + 1) + ' von ' + (shown + 1 + new Set(queue.filter(q => q !== r.w)).size);
    if (Settings.get('cardsAutoSay') && TTS.available) setTimeout(() => { if (active && cur === r.w) say(false); }, 150);
  }

  async function showBack() {
    const r = Words.get(cur);
    if (!r) return;
    $('card-hint').hidden = true;
    $('card-ctx').hidden = true;
    $('card-back').hidden = false;
    $('card-show').hidden = true;
    $('card-grade').hidden = false;
    $('card-more').hidden = false;
    $('card-ipa').textContent = r.ipa || '';
    $('card-ctx2').innerHTML = r.ctx ? highlight(shortCtx(r.ctx, r.w), r.w) + (r.book ? '<div class="muted small">' + esc(r.book) + '</div>' : '') : '';
    $('card-tip').hidden = !((r.streak || 0) >= 3 && (r.ivl || 0) >= 7);
    ['again', 'hard', 'good'].forEach(g => { $('cg-' + g).querySelector('small').textContent = ivlLabel(nextIvl(r, g)); });
    const w = r.w;
    $('card-tr').textContent = r.tr || '…';
    if (!r.tr) translationOf(r).then(t => { if (cur === w) $('card-tr').textContent = t || 'Keine Übersetzung gespeichert.'; });
    // echte Aufnahme (online, einmal pro Wort gemerkt)
    recUrl = r.audio || '';
    $('card-rec').hidden = !recUrl;
    if (!recUrl && !r.noAudio && !w.includes(' ') && navigator.onLine) {
      const p = await Online.pronunciation(w);
      if (cur !== w) return;
      if (p && p.audio) { recUrl = p.audio; $('card-rec').hidden = false; }
      if (p) {
        r.audio = p.audio || ''; if (!p.audio) r.noAudio = true;
        if (!r.ipa && p.ipa) { r.ipa = p.ipa; $('card-ipa').textContent = p.ipa; }
        DB.put('words', r);            // nur lokal merken, kein neuer Abgleich nötig
      }
    }
  }

  async function next() {
    cur = queue.shift() || null;
    while (cur && !(Words.get(cur) && isCard(Words.get(cur)))) cur = queue.shift() || null;
    if (!cur) return finish();
    showCard();
    renderInfo();
  }

  async function finish() {
    $('card').hidden = true;
    $('card-show').hidden = true;
    $('card-grade').hidden = true;
    $('card-more').hidden = true;
    const c = await counts();
    const more = c.due + c.newNow;
    $('cards-done').hidden = false;
    $('cards-done-text').innerHTML = !c.total
      ? '<b>Noch keine Karten.</b><br>Markieren Sie beim Lesen unbekannte Wörter – sie erscheinen hier automatisch.'
      : more
        ? '<b>Runde geschafft.</b><br>Es warten noch ' + more + ' Karten für heute.'
        : '<b>Fertig für heute!</b><br>' + (shown ? shown + ' Karten geübt. ' : '') + 'Die nächsten Karten kommen morgen wieder.';
    $('cards-again').hidden = !more;
    renderInfo();
  }

  async function open() {
    active = true;
    shown = 0;
    queue = await buildQueue();
    Goal.start();
    next();
  }

  function close() {
    if (!active) return;
    active = false;
    cur = null;
    TTS.stop && TTS.stop();
    Goal.stop();
  }

  async function markKnown() {
    const r = Words.get(cur);
    if (!r) return next();
    queue = queue.filter(q => q !== r.w);
    r.st = 3;
    await Words.set(r);
    App.toast('„' + r.w + '“ als gelernt markiert.');
    shown++;
    next();
  }

  async function remove() {
    const w = cur;
    if (!w) return;
    await Words.remove(w);
    App.toast('„' + w + '“ gelöscht.');
    queue = queue.filter(q => q !== w);
    shown++;
    next();
  }

  function bind() {
    $('card-say').onclick = () => say(false);
    $('card-say-slow').onclick = () => say(true);
    $('card-hint').onclick = () => { $('card-ctx').hidden = false; $('card-hint').hidden = true; };
    $('card-show').onclick = showBack;
    $('card-rec').onclick = () => { if (recUrl) new Audio(recUrl).play().catch(() => App.toast('Aufnahme nicht abspielbar.')); };
    $('cg-again').onclick = () => grade('again');
    $('cg-hard').onclick = () => grade('hard');
    $('cg-good').onclick = () => grade('good');
    $('card-known').onclick = markKnown;
    $('card-del').onclick = remove;
    $('cards-again').onclick = open;
    // Tastatur (z. B. am PC): Leertaste = Antwort, 1/2/3 = Bewertung
    document.addEventListener('keydown', e => {
      if (!active || e.target.closest('input,select,textarea')) return;
      if (e.key === ' ' && !$('card-show').hidden) { e.preventDefault(); showBack(); }
      else if (!$('card-grade').hidden && ['1', '2', '3'].includes(e.key)) grade(['again', 'hard', 'good'][Number(e.key) - 1]);
    });
  }

  return { open, close, bind, counts, shortCtx, _nextIvl: nextIvl };
})();
