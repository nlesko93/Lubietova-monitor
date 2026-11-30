// Ľubietová naživo — služba pre push notifikácie (Cloudflare Worker).
//
// Úloha je zámerne malá: uchováva ANONYMNÉ odbery (adresu na doručenie,
// ktorú vytvorí prehliadač, a zvolené témy) a VAPID kľúč. Žiadne mená,
// e-maily ani iné údaje o ľuďoch. Samotné šifrovanie a odosielanie robí
// GitHub Actions (scripts/push/notify.mjs) — tak sa neobmedzujeme limitmi
// bezplatného Workera na počet odoslaní.
//
// Verejné:   GET  /config       → { publicKey, topics, version }
//            POST /subscribe    { subscription, topics }
//            POST /unsubscribe  { endpoint }
// Pre Actions (Authorization: Bearer SEND_KEY):
//            GET  /admin/state  → { vapid, sent, count }
//            GET  /admin/subs?cursor=…  → { subs: [{ id, e, k, t }], cursor }
//            POST /admin/sent   { ids }      (zapamätá odoslané upozornenia)
//            POST /admin/remove { ids }      (zruší neplatné odbery)
//
// Väzby (nastaví scripts/push/deploy.mjs): SUBS (KV), SEND_KEY (secret),
// ALLOWED_ORIGINS, VERSION.

export const TOPICS = ['odpad', 'podujatia', 'vystrahy', 'elektrina', 'obec', 'kostol', 'ovzdusie'];

// Prijímame len adresy skutočných push služieb prehliadačov.
const PUSH_HOST = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/i;
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : (allowed[0] || '*'),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    const json = (data, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
    });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    try {
      const p = url.pathname.replace(/\/+$/, '') || '/';

      if (p === '/config' && req.method === 'GET') {
        const vapid = await getVapid(env);
        return json({ publicKey: vapid.publicKey, topics: TOPICS, version: env.VERSION || '' });
      }

      if (p === '/subscribe' && req.method === 'POST') {
        const body = await readJson(req);
        const sub = body?.subscription;
        const endpoint = String(sub?.endpoint || '');
        let host = '';
        try { const u = new URL(endpoint); host = u.protocol === 'https:' ? u.hostname : ''; } catch { /* neplatná */ }
        const p256dh = String(sub?.keys?.p256dh || ''), auth = String(sub?.keys?.auth || '');
        if (!PUSH_HOST.test(host) || !B64URL.test(p256dh) || !B64URL.test(auth) || p256dh.length > 120 || auth.length > 40) {
          return json({ ok: false, error: 'neplatný odber' }, 400);
        }
        const topics = [...new Set((Array.isArray(body.topics) ? body.topics : []).filter(t => TOPICS.includes(t)))];
        const meta = { e: endpoint, k: { p256dh, auth }, t: topics };
        if (JSON.stringify(meta).length > 1000) return json({ ok: false, error: 'príliš dlhá adresa' }, 400);
        const id = await idOf(endpoint);
        // celý odber je v metadátach — Actions ho tak dostane jedným list()
        await env.SUBS.put(`s:${id}`, String(Date.now()), { metadata: meta });
        return json({ ok: true, topics });
      }

      if (p === '/unsubscribe' && req.method === 'POST') {
        const body = await readJson(req);
        const endpoint = String(body?.endpoint || '');
        if (endpoint) await env.SUBS.delete(`s:${await idOf(endpoint)}`);
        return json({ ok: true });
      }

      if (p.startsWith('/admin/')) {
        if (!(await authorized(req, env))) return json({ ok: false, error: 'unauthorized' }, 401);

        if (p === '/admin/state' && req.method === 'GET') {
          const [vapid, sent] = await Promise.all([getVapid(env, true), env.SUBS.get('sent', 'json')]);
          return json({ ok: true, vapid, sent: sent || {} });
        }
        if (p === '/admin/subs' && req.method === 'GET') {
          const list = await env.SUBS.list({ prefix: 's:', cursor: url.searchParams.get('cursor') || undefined });
          return json({
            ok: true,
            subs: list.keys.filter(k => k.metadata?.e).map(k => ({ id: k.name.slice(2), ...k.metadata })),
            cursor: list.list_complete ? null : list.cursor,
          });
        }
        if (p === '/admin/sent' && req.method === 'POST') {
          const { ids = [] } = (await readJson(req)) || {};
          const sent = (await env.SUBS.get('sent', 'json')) || {};
          const now = Date.now();
          for (const id of ids.slice(0, 500)) sent[String(id).slice(0, 200)] = now;
          // pamätáme si 120 dní
          for (const [k, t] of Object.entries(sent)) if (now - t > 120 * 86400e3) delete sent[k];
          await env.SUBS.put('sent', JSON.stringify(sent));
          return json({ ok: true, size: Object.keys(sent).length });
        }
        if (p === '/admin/remove' && req.method === 'POST') {
          const { ids = [] } = (await readJson(req)) || {};
          const ok = ids.filter(id => /^[0-9a-f]{40}$/.test(id)).slice(0, 500);
          await Promise.all(ok.map(id => env.SUBS.delete(`s:${id}`)));
          return json({ ok: true, removed: ok.length });
        }
      }
      return json({ ok: false, error: 'not found' }, 404);
    } catch (e) {
      return json({ ok: false, error: String(e?.message || e).slice(0, 200) }, 500);
    }
  },
};

async function readJson(req) {
  const text = await req.text();
  if (text.length > 8000) throw new Error('príliš veľká požiadavka');
  try { return JSON.parse(text); } catch { return null; }
}

async function idOf(endpoint) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(h)].slice(0, 20).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function authorized(req, env) {
  const got = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const want = env.SEND_KEY || '';
  if (!want || got.length !== want.length) return false;
  // porovnanie v konštantnom čase
  const [a, b] = await Promise.all([got, want].map(s => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// VAPID kľúč (identita odosielateľa) — vytvorí sa raz pri prvom použití
// a zostáva v KV. Verejnú časť dostane prehliadač, súkromnú len Actions.
async function getVapid(env, withPrivate = false) {
  let v = await env.SUBS.get('vapid', 'json');
  if (!v) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
    v = { publicKey: b64url(raw), privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey), created: new Date().toISOString() };
    await env.SUBS.put('vapid', JSON.stringify(v));
  }
  return withPrivate ? v : { publicKey: v.publicKey };
}

const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
