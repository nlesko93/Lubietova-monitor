// Pás „Dnes v obci" — to najdôležitejšie na jeden pohľad: počasie, najbližší
// autobus, zber odpadu, čo je otvorené, výstrahy a odstávky. Každá dlaždica
// je odkaz na príslušnú kartu. Dlaždice sa plnia nezávisle; chýbajúci zdroj
// svoju dlaždicu jednoducho nezobrazí.
import { loadData, getConfig, el, every, timeAgo, daysFromToday, activeAlerts } from '../util.js';
import { nowInObec, statusNow } from './hours.js';
import { lineForDay } from '../busdays.js';
import { ecavServices } from './datacards.js';
import { loadEvents, daysUntil } from './events.js';

const toMin = t => (+t.slice(0, 2)) * 60 + (+t.slice(3, 5));
const ORDER = ['weather', 'bus', 'waste', 'event', 'open', 'church', 'alerts'];

export async function initToday() {
  const box = document.getElementById('today-tiles');
  const foot = document.getElementById('today-foot');
  if (!box) return;
  const tiles = new Map();

  const set = (key, { icon, label, value, sub, href, tone }) => {
    let t = tiles.get(key);
    if (!t) {
      t = el('a', { class: 'today-tile', 'data-key': key });
      tiles.set(key, t);
      // drž stabilné poradie bez ohľadu na to, ktorý zdroj dobehne prvý
      const after = ORDER.slice(ORDER.indexOf(key) + 1).map(k => tiles.get(k)).find(Boolean);
      box.insertBefore(t, after || null);
    }
    t.href = href;
    t.dataset.tone = tone || '';
    t.innerHTML = '';
    t.append(
      el('span', { class: 'today-icon', text: icon }),
      el('span', { class: 'today-text' }, [
        el('span', { class: 'today-label', text: label }),
        el('span', { class: 'today-value', text: value }),
        sub ? el('span', { class: 'today-sub', text: sub }) : null,
      ]),
    );
  };

  // počasie — posiela karta počasia pri každom obnovení
  document.addEventListener('lm:weather', e => {
    const w = e.detail;
    set('weather', {
      icon: w.icon, label: 'Počasie teraz', value: `${w.temp} °C · ${w.desc}`,
      sub: Number.isFinite(w.max) ? `dnes ${w.min} až ${w.max} °C` : '', href: '#card-weather',
    });
  });

  // najbližší autobus (obnovuje sa každých 30 s)
  Promise.all([loadData('buses'), getConfig()]).then(([d, cfg]) => {
    if (!(d.lines || [])[0]) return;
    every(30 * 1000, () => {
      const line = lineForDay(d.lines[0], cfg);   // len dnešné spoje
      const now = new Date();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const parts = [];
      for (const dir of line.directions || []) {
        const next = (dir.departures || []).find(t => toMin(t) >= nowMin);
        const name = dir.dir === 'doBB' ? 'do BB' : 'z BB ďalej';
        parts.push(next ? { name, next, mins: toMin(next) - nowMin } : { name });
      }
      const main = parts.find(p => p.next) || parts[0];
      if (!main) return;
      const fmt = p => (p.next ? `${p.next} (o ${p.mins <= 0 ? 'chvíľu' : p.mins + ' min'})` : 'dnes už nejde');
      const other = parts.find(p => p !== main);
      set('bus', {
        icon: '🚌', label: `Autobus ${main.name}`, value: fmt(main),
        sub: other ? `${other.name}: ${fmt(other)}` : '', href: '#card-buses',
        tone: main.next && main.mins <= 10 ? 'soon' : '',
      });
    });
  }).catch(() => {});

  // najbližší zber odpadu
  loadData('waste').then(d => {
    // prvý termín, ktorý ešte neprešiel (dáta môžu byť pár hodín staré)
    const next = (d.items || []).find(it => daysFromToday(it.date) >= 0);
    if (!next) return;
    const n = daysFromToday(next.date);
    const when = n === 0 ? 'dnes' : n === 1 ? 'zajtra' : `o ${n} ${n < 5 ? 'dni' : 'dní'}`;
    const date = new Intl.DateTimeFormat('sk-SK', { weekday: 'short', day: 'numeric', month: 'numeric' }).format(new Date(next.date));
    set('waste', {
      icon: '♻️', label: 'Zber odpadu', value: `${when} · ${next.title}`, sub: date,
      href: '#card-waste', tone: n <= 1 ? 'soon' : '',
    });
  }).catch(() => {});

  // čo je práve otvorené
  getConfig().then(cfg => {
    const places = cfg.openingHours || [];
    if (!places.length) return;
    every(60 * 1000, () => {
      const now = nowInObec();
      const st = places.map(p => ({ name: p.name.replace(/\s*\(.*\)$/, ''), ...statusNow(p, now, cfg) }));
      const open = st.filter(s => s.open);
      const closed = st.filter(s => s.open === false);
      const check = st.filter(s => s.open === null);
      set('open', {
        icon: '🏪', label: 'Otvorené teraz',
        value: open.length ? open.map(s => s.name).join(', ') : check.length ? 'sviatočné hodiny' : 'všetko zatvorené',
        sub: [
          check.length ? `overte si: ${check.map(s => s.name).join(', ')}` : '',
          closed.length ? `zatvorené: ${closed.map(s => s.name).join(', ')}` : '',
        ].filter(Boolean).join(' · ') || 'všetko otvorené',
        href: '#card-hours',
      });
    });
  }).catch(() => {});

  // najbližšie podujatie (ak je do 14 dní)
  loadEvents().then(evs => {
    const e = evs[0];
    if (!e) return;
    const n = daysUntil(e.date);
    if (n > 14) return;
    const day = n === 0 ? 'dnes' : n === 1 ? 'zajtra' : new Intl.DateTimeFormat('sk-SK', { weekday: 'short', day: 'numeric', month: 'numeric' }).format(new Date(e.date + 'T12:00:00'));
    set('event', {
      icon: '🎉', label: 'Podujatie v obci', value: e.title,
      sub: [day, e.time, e.place].filter(Boolean).join(' · '), href: '#card-events', tone: n <= 1 ? 'soon' : '',
    });
  }).catch(() => {});

  // najbližšia bohoslužba v obci
  Promise.all([loadData('church'), getConfig()]).then(([d, cfg]) => {
    const place = cfg.church?.place || 'Ľubietová';
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bratislava' }).format(new Date());
    const nowHm = new Intl.DateTimeFormat('sk-SK', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Bratislava' }).format(new Date());
    const cands = [];
    const kat = (d.items || []).find(x => x.place === place && (x.date > today || (x.date === today && x.time >= nowHm)));
    if (kat) cands.push({ date: kat.date, time: kat.time, what: `${kat.kind} (katolícky kostol)` });
    const [ev] = ecavServices(d.ecav, cfg.church?.ecavSpecial);
    if (ev) cands.push({ date: ev.date, time: ev.time, what: `Služby Božie${ev.name ? ` – ${ev.name}` : ''} (evanjelický kostol)` });
    cands.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const next = cands[0];
    if (!next) return;
    const n = Math.round((Date.parse(next.date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400e3);
    const day = n === 0 ? 'dnes' : n === 1 ? 'zajtra' : new Intl.DateTimeFormat('sk-SK', { weekday: 'long' }).format(new Date(next.date + 'T12:00:00'));
    const other = cands[1] && cands[1].date === next.date ? ` · ${cands[1].time} ${cands[1].what.split(' (')[0]}` : '';
    set('church', { icon: '⛪', label: 'Bohoslužba v obci', value: `${day} ${next.time}`, sub: next.what + other, href: '#card-church', tone: n === 0 ? 'soon' : '' });
  }).catch(() => {});

  // výstrahy a odstávky — jedna dlaždica, upozorní len keď niečo je
  Promise.allSettled([loadData('alerts'), loadData('outages')]).then(([a, o]) => {
    // „žiadne" smie svietiť len vtedy, keď sa oba zdroje naozaj načítali
    const aOk = a.status === 'fulfilled' && a.value.ok, oOk = o.status === 'fulfilled' && o.value.ok;
    const alerts = aOk ? activeAlerts(a.value.items) : [];
    const outages = oOk ? (o.value.items || []) : [];
    if (!alerts.length && !outages.length && !(aOk && oOk)) {
      const missing = [aOk ? '' : 'výstrahy', oOk ? '' : 'odstávky'].filter(Boolean).join(' a ');
      set('alerts', { icon: '❔', label: 'Výstrahy a odstávky', value: 'nepodarilo sa overiť', sub: `zdroj je nedostupný: ${missing}`, href: '#card-alerts' });
      return;
    }
    if (!alerts.length && !outages.length) {
      set('alerts', { icon: '✅', label: 'Výstrahy a odstávky', value: 'žiadne', sub: 'počasie aj elektrina v poriadku', href: '#card-alerts' });
      return;
    }
    const bits = [];
    if (alerts.length) bits.push(`${alerts.length}× výstraha (${alerts[0].event})`);
    if (outages.length) bits.push(`${outages.length}× odstávka elektriny`);
    set('alerts', {
      icon: '⚠️', label: 'Výstrahy a odstávky', value: bits[0], sub: bits[1] || '',
      href: alerts.length ? '#card-alerts' : '#card-outages', tone: 'warn',
    });
  });

  // vek dát z GitHub Actions (posledný úspešný beh)
  loadData('_meta').then(m => {
    if (!foot || !m.updated) return;
    const ageH = (Date.now() - new Date(m.updated).getTime()) / 3600e3;
    foot.textContent = ageH > 3
      ? `⚠ Údaje zo zdrojov obce sú staršie — posledná aktualizácia ${timeAgo(m.updated)}. Počasie, lietadlá a obloha sú stále naživo.`
      : `Údaje zo zdrojov aktualizované ${timeAgo(m.updated)} · počasie, lietadlá a obloha naživo`;
    foot.classList.toggle('stale', ageH > 3);
  }).catch(() => {});
}
