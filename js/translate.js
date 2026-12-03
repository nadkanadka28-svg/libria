/* LIBRIA – Online-Übersetzung (MyMemory oder DeepL über eigenen Proxy) und Aussprache-Aufnahmen */
'use strict';

const Online = (() => {

  async function mymemory(text) {
    // MyMemory erlaubt max. 500 Bytes pro Anfrage → bei Bedarf in Stücke teilen
    const parts = [];
    let rest = text;
    while (rest.length) {
      let cut = rest.length;
      if (new TextEncoder().encode(rest).length > 480) {
        cut = Math.min(rest.length, 420);
        const sp = rest.lastIndexOf(' ', cut);
        if (sp > 100) cut = sp;
      }
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut).trim();
    }
    const out = [];
    for (const p of parts) {
      let url = 'https://api.mymemory.translated.net/get?langpair=en|de&q=' + encodeURIComponent(p);
      const mail = Settings.get('mmEmail');
      if (mail) url += '&de=' + encodeURIComponent(mail);
      const res = await fetch(url);
      if (!res.ok) throw new Error('MyMemory antwortet nicht (HTTP ' + res.status + ').');
      const js = await res.json();
      if (js.responseStatus && Number(js.responseStatus) !== 200) {
        throw new Error(/LIMIT|QUOTA/i.test(js.responseDetails || '') ? 'Tageslimit von MyMemory erreicht.' : ('MyMemory: ' + (js.responseDetails || 'Fehler')));
      }
      out.push(js.responseData.translatedText);
    }
    return out.join(' ');
  }

  async function deepl(text, context) {
    const url = Settings.get('deeplUrl');
    if (!url) throw new Error('DeepL ist noch nicht eingerichtet (Einstellungen → Online-Übersetzung).');
    const body = { text: [text], target_lang: 'DE', source_lang: 'EN' };
    if (context) body.context = context;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-App-Secret': Settings.get('deeplSecret') || '' },
      body: JSON.stringify(body)
    });
    if (res.status === 401 || res.status === 403) throw new Error('DeepL-Proxy: App-Passwort oder Schlüssel falsch.');
    if (res.status === 456) throw new Error('DeepL: Monatskontingent aufgebraucht.');
    if (!res.ok) throw new Error('DeepL-Proxy antwortet mit HTTP ' + res.status + '.');
    const js = await res.json();
    return js.translations[0].text;
  }

  /** Übersetzt Text ins Deutsche. context = umgebender Satz (nur DeepL nutzt ihn). */
  async function translate(text, context) {
    const provider = Settings.get('provider');
    const k = provider + '|' + text + (provider === 'deepl' && context ? '|' + context : '');
    try {
      const hit = await DB.get('tcache', k);
      if (hit) return { text: hit.v, cached: true, provider };
    } catch (e) { /* ohne Cache weiter */ }
    if (!navigator.onLine) throw new Error('Keine Internetverbindung.');
    const v = provider === 'deepl' ? await deepl(text, context) : await mymemory(text);
    try { await DB.put('tcache', { k, v, at: Date.now() }); } catch (e) { /* egal */ }
    return { text: v, cached: false, provider };
  }

  /** Lautschrift und echte Aufnahme (falls vorhanden) von dictionaryapi.dev */
  async function pronunciation(word) {
    if (!navigator.onLine) return null;
    try {
      const res = await fetch('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word));
      if (!res.ok) return null;
      const js = await res.json();
      const ph = (js[0] && js[0].phonetics) || [];
      const pref = /US/i.test(TTS.lang()) ? '-us' : '-uk';
      const withAudio = ph.filter(p => p.audio);
      const best = withAudio.find(p => p.audio.includes(pref + '.')) || withAudio[0];
      const text = (ph.find(p => p.text) || {}).text || '';
      return { audio: best ? best.audio : '', ipa: text };
    } catch (e) {
      return null;
    }
  }

  async function testDeepl() {
    return deepl('The results were consistent with previous studies.');
  }

  return { translate, pronunciation, testDeepl };
})();
