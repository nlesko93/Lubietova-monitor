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
//            POST /feedback     { kind, text, contact? }  (spätná väzba)
//            POST /hit          { app, month }  (anonymné počítadlo návštev)
// Pre správcu stránky (Authorization: Bearer <heslo správcu>):
//            GET  /owner/feedback          → zoznam spätnej väzby
//            GET  /owner/stats             → { days, months, subs }
//            POST /owner/feedback/delete   { ids }
//            POST /owner/subscribe         { subscription }  (spätná väzba ako upozornenie)
//            (prehliadač posiela SHA-256 hesla v hex, OWNER_KEY = SHA-256 z neho)
// Pre Actions (Authorization: Bearer SEND_KEY):
//            GET  /admin/state  → { vapid, sent, trigger }
//            GET  /admin/subs?cursor=…  → { subs: [{ id, e, k, t }], cursor }
//            POST /admin/sent   { ids }      (zapamätá odoslané upozornenia)
//            POST /admin/remove { ids }      (zruší neplatné odbery)
//            GET  /admin/feedback            → posledná spätná väzba (na upozornenie správcu)
//
// Časovač (Cron Trigger, každých 30 min): ak sú dáta na stránke staršie než
// asi hodina, spustí na GitHube aktualizáciu (workflow_dispatch). Plánované
// behy samotného GitHubu sú len záloha, chodia veľmi nepravidelne.
//
// Väzby (nastaví scripts/push/setup.mjs): SUBS (KV), SEND_KEY (secret),
// OWNER_KEY (SHA-256 hesla správcu, secret), ALLOWED_ORIGINS, VERSION,
// COUNTER (Durable Object s počítadlom), SITE, GH_REPO, GH_REF, GH_TOKEN (secret, len právo spúšťať Actions).

export const TOPICS = ['odpad', 'podujatia', 'vystrahy', 'elektrina', 'obec', 'kostol', 'ovzdusie'];

// Prijímame len adresy skutočných push služieb prehliadačov.
const PUSH_HOST = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/i;
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

// Počítadlo návštev: len súčty za deň a mesiac, nič o jednotlivých ľuďoch.
// Durable Object spracúva požiadavky po jednej, takže sa súbežné nestratia,
// a neuberá z denného limitu zápisov KV (ten potrebujú upozornenia).
const DAILY_CAP = 5000;   // poistka proti umelému nafúknutiu
export class Counter {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS hits (k TEXT, app INTEGER, n INTEGER, PRIMARY KEY (k, app))');
  }
  async fetch(req) {
    if (req.method === 'POST') {
      const { day, app, month } = await req.json();
      const { n } = this.sql.exec('SELECT COALESCE(SUM(n), 0) AS n FROM hits WHERE k = ?', day).one();
      if (n < DAILY_CAP) {
        for (const k of month ? [day, day.slice(0, 7)] : [day]) {
          this.sql.exec('INSERT INTO hits VALUES (?, ?, 1) ON CONFLICT (k, app) DO UPDATE SET n = n + 1', k, app ? 1 : 0);
        }
      }
      return Response.json({ ok: true });
    }
    // dni majú kľúč RRRR-MM-DD, mesiace RRRR-MM
    const rows = (len, limit) => this.sql.exec(
      'SELECT k, SUM(CASE WHEN app = 1 THEN n ELSE 0 END) AS app, SUM(CASE WHEN app = 0 THEN n ELSE 0 END) AS web FROM hits WHERE LENGTH(k) = ? GROUP BY k ORDER BY k DESC LIMIT ?', len, limit).toArray();
    const { first } = this.sql.exec('SELECT MIN(k) AS first FROM hits WHERE LENGTH(k) = 10').one();
    return Response.json({ days: rows(10, 30), months: rows(7, 12), since: first });
  }
}
const counter = env => env.COUNTER.get(env.COUNTER.idFromName('main'));
const localDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bratislava' }).format(new Date());

const REFRESH_AFTER_MIN = 50;

// Vráti 'off' | 'fresh' | 'ok' | 'error'; výsledok pokusu si zapamätá pre Actions.
export async function refreshIfStale(env, now = Date.now()) {
  if (!env.GH_TOKEN || !env.GH_REPO || !env.GH_REF) return 'off';
  try {
    const r = await fetch(`${env.SITE}data/_meta.json?t=${now}`, { signal: AbortSignal.timeout(10000) });
    const ageMin = r.ok ? (now - Date.parse((await r.json()).updated)) / 60e3 : Infinity;
    if (ageMin < REFRESH_AFTER_MIN) return 'fresh';
  } catch { /* stránka neodpovedá → radšej obnoviť */ }
  let status = 0;
  try {
    const r = await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/update.yml/dispatches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json', 'User-Agent': 'lubietova-monitor',
      },
      body: JSON.stringify({ ref: env.GH_REF }),
      signal: AbortSignal.timeout(15000),
    });
    status = r.status;
  } catch { /* status 0 = GitHub neodpovedal */ }
  const ok = status >= 200 && status < 300;
  await env.SUBS.put('trigger', JSON.stringify({ t: now, ok, status }));
  return ok ? 'ok' : 'error';
}

export default {
  async scheduled(controller, env) {
    console.log('obnova dát:', await refreshIfStale(env));
  },

  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : (allowed[0] || '*'),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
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
        return json({ publicKey: vapid.publicKey, topics: TOPICS, feedback: !!env.OWNER_KEY, version: env.VERSION || '' });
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
        const id = await idOf(endpoint);
        const prev = (await env.SUBS.getWithMetadata(`s:${id}`)).metadata;
        const meta = { e: endpoint, k: { p256dh, auth }, t: topics, ...(prev?.o ? { o: 1 } : {}) };
        if (JSON.stringify(meta).length > 1000) return json({ ok: false, error: 'príliš dlhá adresa' }, 400);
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

      // --- spätná väzba od návštevníkov (bez IP adries, bez registrácie) ---
      if (p === '/feedback' && req.method === 'POST') {
        if (!env.OWNER_KEY) return json({ ok: false, error: 'spätná väzba nie je zapnutá' }, 503);
        const b = (await readJson(req)) || {};
        if (b.website) return json({ ok: true });            // pasca na roboty
        const text = String(b.text || '').trim().slice(0, 2000);
        const contact = String(b.contact || '').trim().slice(0, 200);
        const kind = FEEDBACK_KINDS.includes(b.kind) ? b.kind : 'ine';
        if (text.length < 3) return json({ ok: false, error: 'správa je prázdna' }, 400);
        if (!(await rateOk(req, env))) return json({ ok: false, error: 'Príliš veľa správ, skús to neskôr.' }, 429);
        const ts = Date.now();
        // kľúč zoradený od najnovšej
        const id = `${String(9e15 - ts).padStart(16, '0')}-${crypto.randomUUID().slice(0, 8)}`;
        await env.SUBS.put(`f:${id}`, JSON.stringify({ kind, text, contact, ts, page: String(b.page || '').slice(0, 100) }),
          { metadata: { kind, ts, preview: text.slice(0, 160) } });
        return json({ ok: true });
      }

      // --- anonymné počítadlo návštev ---
      if (p === '/hit' && req.method === 'POST') {
        if (!env.COUNTER) return json({ ok: false, error: 'počítadlo nie je zapnuté' }, 503);
        if (!allowed.includes(origin)) return json({ ok: false, error: 'neznámy pôvod' }, 403);
        const b = (await readJson(req)) || {};
        await counter(env).fetch('https://counter/', { method: 'POST', body: JSON.stringify({ day: localDay(), app: b.app === true, month: b.month === true }) });
        return json({ ok: true });
      }

      if (p.startsWith('/owner/')) {
        if (!(await ownerOk(req, env))) return json({ ok: false, error: 'nesprávne heslo' }, 401);
        if (p === '/owner/stats' && req.method === 'GET') {
          if (!env.COUNTER) return json({ ok: false, error: 'počítadlo nie je zapnuté' }, 503);
          const [stats, list] = await Promise.all([counter(env).fetch('https://counter/').then(r => r.json()), env.SUBS.list({ prefix: 's:' })]);
          return json({ ok: true, today: localDay(), ...stats, subs: list.keys.length });
        }
        if (p === '/owner/feedback' && req.method === 'GET') {
          const list = await env.SUBS.list({ prefix: 'f:', limit: 200 });
          const items = await Promise.all(list.keys.map(async k => ({ id: k.name.slice(2), ...((await env.SUBS.get(k.name, 'json')) || {}) })));
          return json({ ok: true, items });
        }
        if (p === '/owner/feedback/delete' && req.method === 'POST') {
          const { ids = [] } = (await readJson(req)) || {};
          const ok = ids.filter(id => /^[0-9]{16}-[0-9a-f]{8}$/.test(id)).slice(0, 200);
          await Promise.all(ok.map(id => env.SUBS.delete(`f:${id}`)));
          return json({ ok: true, removed: ok.length });
        }
        if (p === '/owner/subscribe' && req.method === 'POST') {
          const { subscription } = (await readJson(req)) || {};
          const id = await idOf(String(subscription?.endpoint || ''));
          const cur = await env.SUBS.getWithMetadata(`s:${id}`);
          if (!cur.metadata) return json({ ok: false, error: 'najprv zapni upozornenia' }, 400);
          await env.SUBS.put(`s:${id}`, cur.value || String(Date.now()), { metadata: { ...cur.metadata, o: 1 } });
          return json({ ok: true });
        }
      }

      if (p.startsWith('/admin/')) {
        if (!(await authorized(req, env))) return json({ ok: false, error: 'unauthorized' }, 401);

        if (p === '/admin/state' && req.method === 'GET') {
          const [vapid, sent, trigger] = await Promise.all([getVapid(env, true), env.SUBS.get('sent', 'json'), env.SUBS.get('trigger', 'json')]);
          return json({ ok: true, vapid, sent: sent || {}, trigger: env.GH_TOKEN ? trigger : null });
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
        if (p === '/admin/feedback' && req.method === 'GET') {
          const list = await env.SUBS.list({ prefix: 'f:', limit: 50 });
          return json({ ok: true, items: list.keys.map(k => ({ id: k.name.slice(2), ...k.metadata })) });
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

export const FEEDBACK_KINDS = ['napad', 'chyba', 'udaje', 'ine'];

// najviac 5 správ za hodinu z jednej adresy a 100 za deň spolu
// (IP sa neukladá — len jej odtlačok s krátkou platnosťou)
async function rateOk(req, env) {
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  const hour = new Date().toISOString().slice(0, 13);
  const kIp = `rl:${(await idOf(`${ip}|${hour}`)).slice(0, 16)}`;
  const kDay = `rd:${hour.slice(0, 10)}`;
  const [a, d] = await Promise.all([env.SUBS.get(kIp), env.SUBS.get(kDay)]);
  if (+a >= 5 || +d >= 100) return false;
  await Promise.all([
    env.SUBS.put(kIp, String(+a + 1), { expirationTtl: 3700 }),
    env.SUBS.put(kDay, String(+d + 1), { expirationTtl: 2 * 86400 }),
  ]);
  return true;
}

async function ownerOk(req, env) {
  if (!env.OWNER_KEY) return false;
  const pass = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pass));
  const got = [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
  return safeEqual(got, env.OWNER_KEY);
}

async function safeEqual(got, want) {
  if (!want || got.length !== want.length) return false;
  const [a, b] = await Promise.all([got, want].map(s => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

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
  return safeEqual(got, env.SEND_KEY || '');   // porovnanie v konštantnom čase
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
