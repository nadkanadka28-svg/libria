/* LIBRIA – Sprachausgabe über die Stimmen des Geräts (Web Speech API) */
'use strict';

const TTS = (() => {
  const synth = window.speechSynthesis || null;
  let voices = [];
  let current = null;

  function loadVoices() {
    if (!synth) return [];
    voices = synth.getVoices().filter(v => /^en([-_]|$)/i.test(v.lang));
    voices.sort((a, b) => (a.lang.localeCompare(b.lang)) || a.name.localeCompare(b.name));
    return voices;
  }
  if (synth) {
    loadVoices();
    synth.addEventListener && synth.addEventListener('voiceschanged', () => {
      loadVoices();
      document.dispatchEvent(new Event('voices-ready'));
    });
  }

  function voice() {
    if (!voices.length) loadVoices();
    const want = Settings.get('voice');
    return voices.find(v => v.voiceURI === want) ||
      voices.find(v => /en[-_]GB/i.test(v.lang)) ||
      voices.find(v => /en[-_]US/i.test(v.lang)) || voices[0] || null;
  }

  function lang() {
    const v = voice();
    return v ? v.lang : 'en-GB';
  }

  /** Spricht Text. Gibt ein Promise zurück, das am Ende (oder beim Abbruch) erfüllt wird. */
  function speak(text, opts = {}) {
    return new Promise(resolve => {
      if (!synth) { resolve(false); return; }
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const v = voice();
      if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-GB';
      u.rate = opts.rate || Settings.get('rate') || 0.9;
      u.onend = () => { if (current === u) current = null; resolve(true); };
      u.onerror = () => { if (current === u) current = null; resolve(false); };
      current = u;
      // Chrome-Eigenheit: kurze Pause nach cancel() nötig
      setTimeout(() => synth.speak(u), 30);
    });
  }

  function stop() {
    if (synth) synth.cancel();
    current = null;
  }

  return {
    available: !!synth,
    voices: () => (voices.length ? voices : loadVoices()),
    voice, lang, speak, stop,
    speaking: () => !!current
  };
})();
