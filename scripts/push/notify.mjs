// Pošle push notifikácie podľa čerstvých dát (beží v Actions po nasadení
// stránky, aby ťuknutie na upozornenie otvorilo už aktuálne dáta).
//
// Každé upozornenie má stabilné id; odoslané id si pamätá Worker, takže sa
// nič nepošle dvakrát. Pri úplne prvom behu sa „novinky" (oznamy, podujatia…)
// len zapamätajú, aby ľudia nedostali naraz všetko staré.
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { CONFIG, ROOT } from '../fetch/lib.mjs';
import { sendKey, token } from './cf.mjs';
import { sendPush } from './webpush.mjs';

const TZ = 'Europe/Bratislava';
const DRY = process.env.PUSH_DRY_RUN === '1';
const SITE = CONFIG.siteUrl;

const readData = async name => {
  try { return JSON.parse(await readFile(`${ROOT}data/${name}.json`, 'utf8')); } catch { return null; }
};
const localParts = (d = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
};
const addDays = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 86400e3);
const h = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 10);
const fmtDay = iso => new Intl.DateTimeFormat('sk-SK', { weekday: 'long', day: 'numeric', month: 'numeric', timeZone: 'UTC' }).format(new Date(iso + 'T12:00:00Z'));
const fmtWhen = iso => new Intl.DateTimeFormat('sk-SK', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(new Date(iso));
const cut = (s, n) => (s = String(s || '').replace(/\s+/g, ' ').trim()).length > n ? s.slice(0, n - 1) + '…' : s;

// --- kandidáti na upozornenie -------------------------------------------
// kind 'news' = novinka (pri prvom behu sa len zapamätá), 'timed' = pripomienka
export async function candidates(now = new Date()) {
  const { date: today, hour } = localParts(now);
  const tomorrow = addDays(today, 1);
  const evening = hour >= 16 && hour < 22;
  const out = [];
  const add = n => out.push({ urgency: 'normal', ...n });

  // 🗑️ odpad — večer pred zberom
  const waste = await readData('waste');
  if (waste?.ok && evening) {
    const kinds = (waste.items || []).filter(i => i.date === tomorrow).map(i => i.title);
    if (kinds.length) add({
      id: `odpad:${tomorrow}`, topic: 'odpad', kind: 'timed',
      title: `🗑️ Zajtra sa vyváža: ${kinds.join(', ')}`,
      body: `${fmtDay(tomorrow)} · nezabudnite vyložiť nádoby`,
      url: '#card-waste', ttl: 10 * 3600,
    });
  }

  // 🎉 podujatia — nové ohlásené + pripomienka deň vopred
  try {
    const ev = JSON.parse(await readFile(`${ROOT}events.json`, 'utf8'));
    for (const e of ev.events || []) {
      if (!e.date || (e.dateEnd || e.date) < today) continue;
      const key = `${e.date}:${h(e.title)}`;
      const when = [fmtDay(e.date), e.time ? (e.end ? `${e.time}–${e.end}` : `od ${e.time}`) : null, e.place].filter(Boolean).join(' · ');
      add({ id: `podujatie:${key}`, topic: 'podujatia', kind: 'news', title: `🎉 ${cut(e.title, 80)}`, body: when, url: '#card-events' });
      if (e.date === tomorrow && evening) {
        add({ id: `podujatie-zajtra:${key}`, topic: 'podujatia', kind: 'timed', title: `🎉 Zajtra: ${cut(e.title, 70)}`, body: when, url: '#card-events', ttl: 10 * 3600 });
      }
    }
  } catch { /* events.json chýba */ }

  // ⚠️ výstrahy SHMÚ (Meteoalarm) pre naše územie
  const alerts = await readData('alerts');
  const color = { yellow: 'žltá', orange: 'oranžová', red: 'červená' };
  for (const a of alerts?.ok ? alerts.items || [] : []) {
    if (a.expires && Date.parse(a.expires) < now.getTime()) continue;
    const sev = color[String(a.severity).toLowerCase()];
    const span = [a.onset ? `od ${fmtWhen(a.onset)}` : null, a.expires ? `do ${fmtWhen(a.expires)}` : null].filter(Boolean).join(' ');
    add({
      id: `vystraha:${h(`${a.event}|${a.severity}|${a.onset}`)}`, topic: 'vystrahy', kind: 'timed',
      title: `⚠️ Výstraha: ${a.event}${sev ? ` (${sev})` : ''}`,
      body: [span, cut(a.description, 120)].filter(Boolean).join(' — ') || 'Výstraha SHMÚ pre okres Banská Bystrica.',
      url: '#card-alerts', urgency: /red|orange/i.test(a.severity) ? 'high' : 'normal',
    });
  }

  // ⚡ odstávky elektriny
  const outages = await readData('outages');
  for (const o of outages?.ok ? outages.items || [] : []) {
    if (o.date && Date.parse(o.date) < now.getTime() - 30 * 86400e3) continue;
    add({ id: `elektrina:${h(o.link || o.title)}`, topic: 'elektrina', kind: 'news', title: `⚡ ${cut(o.title, 90)}`, body: cut(o.summary, 160) || 'Plánovaná odstávka elektriny.', url: '#card-outages' });
  }

  // 📋 obec — úradná tabuľa, oznamy, zastupiteľstvo (len posledných 14 dní)
  const obec = await readData('obec');
  const secName = { tabula: 'Úradná tabuľa', oznamy: 'Oznam obce', zastupitelstvo: 'Zastupiteľstvo', podujatia: 'Podujatie obce' };
  for (const s of obec?.ok ? obec.sections || [] : []) {
    if (!secName[s.key]) continue;
    for (const it of s.items || []) {
      if (it.date && dayDiff(today, it.date) > 14) continue;
      add({ id: `obec:${s.key}:${h(it.link + it.title)}`, topic: 'obec', kind: 'news', group: `obec:${s.key}`, groupTitle: secName[s.key], title: `📋 ${secName[s.key]}`, body: cut(it.title, 160), url: '#card-obec' });
    }
  }

  // ⛪ farnosť — nové oznamy (posledných 7 dní)
  const church = await readData('church');
  for (const p of church?.ok ? church.posts || [] : []) {
    if (p.date && dayDiff(today, p.date) > 7) continue;
    add({ id: `kostol:${h(p.link + p.title)}`, topic: 'kostol', kind: 'news', group: 'kostol', groupTitle: 'Farské oznamy', title: `⛪ ${cut(p.title, 80)}`, body: cut(p.perex, 160), url: '#card-church' });
  }

  // 🌫️ ovzdušie — vlastný snímač, najviac raz za deň, len cez deň
  const air = await readData('airsensor');
  const own = (air?.ok ? air.items || [] : []).find(i => i.own);
  const limit = CONFIG.push?.pm25Limit ?? 50;
  if (own && own.pm25 > limit && hour >= 7 && hour < 21 && now - Date.parse(own.ts) < 2 * 3600e3) {
    add({
      id: `ovzdusie:${today}`, topic: 'ovzdusie', kind: 'timed',
      title: `🌫️ Zhoršené ovzdušie: PM2.5 ${Math.round(own.pm25)} µg/m³`,
      body: 'Snímač v obci ukazuje vysoké znečistenie. Zvážte vetranie a pobyt vonku.', url: '#card-air', ttl: 6 * 3600,
    });
  }
  return out;
}

// viac nových položiek v tej istej skupine → jedno súhrnné upozornenie
function groupNews(list) {
  const out = [], groups = new Map();
  for (const n of list) {
    if (!n.group) { out.push(n); continue; }
    if (!groups.has(n.group)) groups.set(n.group, []);
    groups.get(n.group).push(n);
  }
  for (const items of groups.values()) {
    if (items.length <= 2) { out.push(...items); continue; }
    const f = items[0];
    out.push({ ...f, ids: items.map(i => i.id), title: `${f.title.split(' ')[0]} ${f.groupTitle}: ${items.length} ${items.length < 5 ? 'nové' : 'nových'}`, body: items.slice(0, 3).map(i => i.body).join(' · ') });
  }
  return out;
}

async function api(base, path, opts = {}) {
  const res = await fetch(base + path, {
    ...opts,
    headers: { Authorization: `Bearer ${sendKey()}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(`${path}: HTTP ${res.status} ${data.error || ''}`);
  return data;
}

async function main() {
  const push = await readData('push');
  if (!token() || !push?.enabled || !push.url) { console.log('notifikácie: nie sú nastavené — preskakujem'); return; }
  const all = await candidates();
  const state = await api(push.url, '/admin/state');
  // 💬 spätná väzba — upozornenie len pre zariadenia správcu
  if (push.feedback) {
    const kinds = { napad: 'nápad', chyba: 'chyba', udaje: 'údaje', ine: 'správa' };
    try {
      const fb = await api(push.url, '/admin/feedback');
      for (const f of fb.items || []) {
        all.push({ id: `fb:${f.id}`, topic: 'spatna-vazba', owner: true, kind: 'timed', group: 'fb', groupTitle: 'Spätná väzba',
          title: `💬 Spätná väzba: ${kinds[f.kind] || 'správa'}`, body: cut(f.preview, 160), url: '#spravca', urgency: 'normal' });
      }
    } catch (e) { console.log('notifikácie: spätnú väzbu sa nepodarilo načítať —', e.message); }
  }
  const sent = state.sent || {};
  const firstRun = Object.keys(sent).length === 0;
  const fresh = all.filter(n => !sent[n.id]);
  console.log(`notifikácie: kandidátov ${all.length}, nových ${fresh.length}${firstRun ? ' (prvý beh)' : ''}`);
  if (!fresh.length) return;

  // prvý beh: staré novinky len zapamätať
  const skip = firstRun ? fresh.filter(n => n.kind === 'news') : [];
  const toSend = groupNews(fresh.filter(n => !skip.includes(n))).slice(0, 8);

  let subs = [];
  if (toSend.length) {
    let cursor = null;
    do {
      const r = await api(push.url, `/admin/subs${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      subs.push(...r.subs);
      cursor = r.cursor;
    } while (cursor);
  }
  console.log(`notifikácie: odberateľov ${subs.length}, posielam ${toSend.length}: ${toSend.map(n => n.id.split(':')[0]).join(', ') || '—'}`);

  const gone = new Set();
  const stats = {};
  for (const n of toSend) {
    const targets = subs.filter(s => (n.owner ? s.o : (s.t || []).includes(n.topic)) && !gone.has(s.id));
    const payload = { title: n.title, body: n.body, url: new URL(n.url, SITE).href, tag: n.ids ? n.group : n.id };
    const st = stats[n.id.split(':')[0]] ||= { ok: 0, gone: 0, err: 0 };
    for (let i = 0; i < targets.length; i += 10) {
      await Promise.all(targets.slice(i, i + 10).map(async s => {
        if (DRY) { st.ok++; return; }
        try {
          const code = await sendPush(s, payload, state.vapid, { subject: SITE, ttl: n.ttl || 24 * 3600, urgency: n.urgency, topic: h(n.ids ? n.group : n.id) });
          if (code === 404 || code === 410) { gone.add(s.id); st.gone++; }
          else if (code >= 200 && code < 300) st.ok++;
          else { st.err++; if (st.err <= 2) console.log(`  ${n.topic}: push služba vrátila HTTP ${code} (${new URL(s.e).hostname})`); }
        } catch (e) { st.err++; if (st.err <= 2) console.log(`  ${n.topic}: ${e.message.slice(0, 120)}`); }
      }));
    }
  }
  console.log('notifikácie: výsledok', JSON.stringify(stats));
  if (gone.size && !DRY) await api(push.url, '/admin/remove', { method: 'POST', body: JSON.stringify({ ids: [...gone] }) });
  const done = [...skip.map(n => n.id), ...toSend.flatMap(n => n.ids || [n.id])];
  if (!DRY) await api(push.url, '/admin/sent', { method: 'POST', body: JSON.stringify({ ids: done }) });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { await main(); } catch (e) { console.error('notifikácie: chyba —', e.message); }
}
