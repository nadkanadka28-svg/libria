/*
 * LIBRIA – DeepL-Weiterleitung für Cloudflare Workers
 *
 * DeepL erlaubt keine Anfragen direkt aus dem Browser. Dieser kleine Dienst nimmt die Anfrage
 * der App entgegen, prüft das App-Passwort und leitet sie mit Ihrem DeepL-Schlüssel weiter.
 * Der Schlüssel bleibt dabei geheim bei Cloudflare und steht nirgends in der App.
 *
 * In Cloudflare unter "Settings → Variables and Secrets" anlegen:
 *   DEEPL_KEY       (Secret)  Ihr DeepL-API-Schlüssel
 *   APP_SECRET      (Secret)  ein frei gewähltes Passwort, das Sie auch in der App eintragen
 *   ALLOWED_ORIGIN  (Text)    Adresse Ihrer App ohne Pfad, z. B. https://ihrname.github.io
 */
export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGIN || '').replace(/\/+$/, '');
    const cors = {
      'Access-Control-Allow-Origin': allowed || 'null',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-App-Secret',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin'
    };
    const reply = (status, body) => new Response(JSON.stringify(body), {
      status, headers: { ...cors, 'Content-Type': 'application/json' }
    });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return reply(405, { error: 'Nur POST erlaubt' });
    if (!allowed || origin !== allowed) return reply(403, { error: 'Herkunft nicht erlaubt' });
    if (!env.APP_SECRET || request.headers.get('X-App-Secret') !== env.APP_SECRET) return reply(401, { error: 'Falsches App-Passwort' });
    if (!env.DEEPL_KEY) return reply(500, { error: 'DEEPL_KEY fehlt' });

    let input;
    try { input = await request.json(); } catch (e) { return reply(400, { error: 'Ungültige Anfrage' }); }
    const text = Array.isArray(input.text) ? input.text.slice(0, 5).map(String) : [];
    if (!text.length || text.join('').length > 5000) return reply(400, { error: 'Text fehlt oder ist zu lang' });

    const body = {
      text,
      target_lang: String(input.target_lang || 'DE').slice(0, 5),
      source_lang: String(input.source_lang || 'EN').slice(0, 5)
    };
    if (input.context) body.context = String(input.context).slice(0, 2000);

    const host = env.DEEPL_KEY.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
    const res = await fetch(host + '/v2/translate', {
      method: 'POST',
      headers: { 'Authorization': 'DeepL-Auth-Key ' + env.DEEPL_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const out = await res.text();
    return new Response(out, { status: res.status, headers: { ...cors, 'Content-Type': 'application/json' } });
  }
};
