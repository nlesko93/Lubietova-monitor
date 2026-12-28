// Zber odpadu — verejný iCal kalendár obce (Google Calendar ICS).
// Parsuje VEVENT bloky, rozbaľuje jednoduché RRULE (WEEKLY/MONTHLY interval)
// a zapíše najbližšie termíny. Roky, pre ktoré je v config.json → wasteSchedule
// tlačený harmonogram obce, sa berú odtiaľ; z kalendára sa k nim pridajú len
// druhy zberu, ktoré v harmonograme nie sú (napr. nebezpečný odpad).
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getText, writeResult, CONFIG, DATA_DIR } from './lib.mjs';

const HORIZON_DAYS = 120;
const MAX_ITEMS = 20;
const SCHEDULED_KINDS = /plast|papier|sklo|komun|zmesov|tko/i;

// { rok: { druh: { note, days: [[dni v januári], [dni vo februári], …] } } } → výskyty
function scheduled(schedule) {
  return Object.entries(schedule).flatMap(([year, kinds]) =>
    Object.entries(kinds).flatMap(([title, { note, days }]) =>
      days.flatMap((list, month) => list.map(day => ({ ts: Date.UTC(+year, month, day, 12), title, note })))));
}

// Celoročný harmonogram ako .ics, ktorý si ľudia pridajú do svojho kalendára:
// celodenné udalosti s pripomienkou deň vopred o 18:00. Stále UID, aby opätovný
// import termíny aktualizoval a nezdvojil.
export function buildIcs(year, kinds) {
  const ymd = ts => new Date(ts).toISOString().slice(0, 10).replace(/-/g, '');
  const esc = s => s.replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');
  const slug = s => s.normalize('NFD').replace(/[^\w ]/g, '').toLowerCase().replace(/ +/g, '-');
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const events = scheduled({ [year]: kinds }).sort((a, b) => a.ts - b.ts).flatMap(ev => [
    'BEGIN:VEVENT',
    `UID:${ymd(ev.ts)}-${slug(ev.title)}@lubietova-monitor`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${ymd(ev.ts)}`,
    `DTEND;VALUE=DATE:${ymd(ev.ts + 86400e3)}`,
    `SUMMARY:${esc(`Zber odpadu: ${ev.title}`)}`,
    ...(ev.note ? [`DESCRIPTION:${esc(ev.note)}`] : []),
    'TRANSP:TRANSPARENT',
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(`Zajtra sa vyváža: ${ev.title}`)}`, 'TRIGGER:-PT6H', 'END:VALARM',
    'END:VEVENT',
  ]);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Lubietova nazivo//Zber odpadu//SK', 'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH', `X-WR-CALNAME:${esc(`Zber odpadu Ľubietová ${year}`)}`, ...events, 'END:VCALENDAR']
    .map(fold).join('\r\n') + '\r\n';
}

// RFC 5545: riadok najviac 75 bajtov, pokračovanie začína medzerou
function fold(line) {
  let out = '', len = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (len + n > 75) { out += '\r\n '; len = 1; }
    out += ch; len += n;
  }
  return out;
}

async function writeCalendars(schedule, thisYear) {
  const out = [];
  await mkdir(DATA_DIR, { recursive: true });
  for (const [year, kinds] of Object.entries(schedule)) {
    if (+year < thisYear) continue;
    const file = `zber-odpadu-lubietova-${year}.ics`;
    await writeFile(path.join(DATA_DIR, file), buildIcs(year, kinds));
    out.push({ year: +year, file: `data/${file}` });
  }
  return out;
}

export async function fetchWaste() {
  if (!CONFIG.wasteIcs) throw new Error('wasteIcs nie je v config.json');
  // Dnešný zvoz ukazuj celý deň, včerajší už nie. „Dnes" = dátum v čase obce
  // (celodenné udalosti sa parsujú na 12:00 UTC, takže stačí porovnať dátumy).
  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bratislava' }).format(new Date());
  const now = Date.parse(`${todayIso}T00:00:00Z`);
  const horizon = Date.now() + HORIZON_DAYS * 86400e3;

  const schedule = CONFIG.wasteSchedule || {};
  const calendars = await writeCalendars(schedule, +todayIso.slice(0, 4));
  let events = [];
  try {
    events = parseIcs(await getText(CONFIG.wasteIcs));
    console.log(`  waste: ${events.length} VEVENT blokov v kalendári`);
  } catch (err) {
    // výpadok kalendára nevadí, ak máme na tento rok harmonogram
    if (!schedule[todayIso.slice(0, 4)]) throw err;
    console.log(`  waste: kalendár nedostupný (${err.message}), používam harmonogram`);
  }

  const upcoming = events
    .flatMap(ev => expand(ev, now, horizon))
    .filter(ev => !(schedule[new Date(ev.ts).getUTCFullYear()] && SCHEDULED_KINDS.test(ev.title)))
    .concat(scheduled(schedule))
    .filter(ev => new Date(ev.ts).toISOString().slice(0, 10) >= todayIso && ev.ts <= horizon)
    .sort((a, b) => a.ts - b.ts)
    .slice(0, MAX_ITEMS)
    .map(ev => ({ date: new Date(ev.ts).toISOString().slice(0, 10), title: ev.title, ...(ev.note && { note: ev.note }) }));

  if (!upcoming.length && events.length) {
    const samples = events.slice(0, 5).map(e => `${e.title}@${e.dtstart}`).join(' | ');
    console.log(`  waste: žiadne budúce termíny; vzorka udalostí: ${samples}`);
  }
  return writeResult('waste', { items: upcoming, calendars, totalEvents: events.length });
}

// --- ICS parser (folded lines, DTSTART date/datetime, základné RRULE) ---

function parseIcs(ics) {
  const unfolded = ics.replace(/\r?\n[ \t]/g, '');
  const events = [];
  for (const block of unfolded.split('BEGIN:VEVENT').slice(1)) {
    const body = block.split('END:VEVENT')[0];
    const prop = name => {
      const m = body.match(new RegExp(`^${name}(?:;[^:\\n]*)?:(.*)$`, 'mi'));
      return m ? m[1].trim() : null;
    };
    const dtstart = prop('DTSTART');
    const title = (prop('SUMMARY') || '')
      .replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\n/g, ' ').trim();
    if (!dtstart || !title) continue;
    events.push({ title, dtstart, rrule: prop('RRULE') });
  }
  return events;
}

function parseIcsDate(s) {
  const m = String(s).match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 12), +(m[5] || 0));
}

// Rozbalí udalosť na výskyty v okne [from, to]; podporuje FREQ=DAILY/WEEKLY/
// MONTHLY s INTERVAL, COUNT a UNTIL — na obecný kalendár zvozu to stačí.
function expand(ev, from, to) {
  const start = parseIcsDate(ev.dtstart);
  if (start == null) return [];
  if (!ev.rrule) return [{ ts: start, title: ev.title }];

  const rule = Object.fromEntries(ev.rrule.split(';').map(p => p.split('=')));
  const freq = rule.FREQ;
  const interval = parseInt(rule.INTERVAL || '1');
  const until = rule.UNTIL ? parseIcsDate(rule.UNTIL) : to;
  const count = rule.COUNT ? parseInt(rule.COUNT) : Infinity;

  const stepDays = { DAILY: 1, WEEKLY: 7 }[freq];
  const out = [];
  if (stepDays) {
    for (let i = 0, ts = start; ts <= Math.min(to, until) && i < count; i++, ts += stepDays * interval * 86400e3) {
      if (ts >= from) out.push({ ts, title: ev.title });
    }
  } else if (freq === 'MONTHLY') {
    const d = new Date(start);
    for (let i = 0; i < count; i++) {
      const ts = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + i * interval, d.getUTCDate(), 12);
      if (ts > Math.min(to, until)) break;
      if (ts >= from) out.push({ ts, title: ev.title });
    }
  } else {
    console.log(`  waste: nepodporované RRULE "${ev.rrule}" (${ev.title})`);
    out.push({ ts: start, title: ev.title });
  }
  return out;
}
