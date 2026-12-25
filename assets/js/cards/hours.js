// Otváracie hodiny miestnych inštitúcií (obecný úrad, pošta, Jednota).
// Statické dáta z config.json; „otvorené/zatvorené teraz" počíta prehliadač
// v čase obce a obnovuje sa každú minútu.
import { getConfig, setStatus, el, TZ, every, todayIso } from '../util.js';
import { dayInfo } from '../busdays.js';

const SHORT = { Pondelok: 'Po', Utorok: 'Ut', Streda: 'St', Štvrtok: 'Št', Piatok: 'Pi', Sobota: 'So', Nedeľa: 'Ne' };
const ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const toMin = t => { const [h, m] = t.split(':'); return (+h) * 60 + (+m); };
const fmt = t => t.replace(/^(\d):/, '0$1:');   // 7:30 → 07:30

// aktuálny deň (0=Po) a minúta dňa v čase obce
export function nowInObec() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { day: ORDER.indexOf(p.weekday), min: (+p.hour) * 60 + (+p.minute), iso: todayIso() };
}

// Sviatky (config.json → holidays): 'closed' = zatvorené, 'check' = predajne
// na Štedrý deň bývajú otvorené skrátene, presné hodiny nepoznáme.
export function holidayState(cfg, place, iso) {
  if (!dayInfo(cfg, new Date(`${iso}T12:00:00Z`)).holiday) return null;
  return place.shop && iso.endsWith('-12-24') ? 'check' : 'closed';
}
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

const weekday = iso => (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7;   // 0 = pondelok
const shortDate = iso => `${+iso.slice(8)}. ${+iso.slice(5, 7)}.`;

// Hodiny miesta v konkrétny deň. Mimoriadne hodiny (config.json → special:
// { "RRRR-MM-DD": [["5:30","11:00"]] alebo [] = zatvorené }) majú prednosť
// pred sviatkom aj pred bežným týždňom.
export function hoursOn(cfg, place, iso) {
  const entry = place.week[weekday(iso)] || { int: [] };
  const special = place.special?.[iso];
  if (special) return { int: special, kind: 'special' };
  const holiday = holidayState(cfg, place, iso);
  if (holiday === 'check' && entry.int.length) return { int: [], kind: 'check' };
  if (holiday) return { int: [], label: 'sviatok', kind: 'holiday' };
  return { ...entry, kind: 'normal' };
}

// stav miesta teraz: { open, text }; open === null = nevieme (Štedrý deň)
export function statusNow(place, now, cfg) {
  const today = hoursOn(cfg, place, now.iso);
  if (today.kind === 'check') return { open: null, text: 'Štedrý deň · skrátené hodiny si overte na predajni' };
  for (const [o, c] of today.int) {
    if (now.min >= toMin(o) && now.min < toMin(c)) return { open: true, text: `otvorené · zatvára ${fmt(c)}` };
  }
  // dnes ešte otvoria?
  const next = today.int.find(([o]) => toMin(o) > now.min);
  if (next) return { open: false, text: `zatvorené · otvára o ${fmt(next[0])}` };
  // najbližší otvárací deň (sviatky a mimoriadne zatvorené dni sa preskočia)
  for (let i = 1; i <= 14; i++) {
    const iso = addDays(now.iso, i);
    const d = hoursOn(cfg, place, iso);
    if (d.int.length) {
      const name = SHORT[place.week[weekday(iso)].d];
      const lbl = i === 1 ? 'zajtra' : i < 7 ? name : `${name} ${shortDate(iso)}`;
      return { open: false, text: `zatvorené · otvára ${lbl} o ${fmt(d.int[0][0])}` };
    }
  }
  return { open: false, text: 'zatvorené' };
}

function dayHours(entry) {
  if (!entry.int.length) return entry.label || 'zatvorené';
  return entry.int.map(([o, c]) => `${fmt(o)}–${fmt(c)}`).join(' · ');
}

export async function initHours() {
  const card = document.getElementById('card-hours');
  const body = document.getElementById('hours-body');
  const cfg = await getConfig();
  const places = cfg.openingHours || [];
  if (!places.length) { card.hidden = true; return; }

  // Kompaktne: jeden riadok na miesto (stav + dnešné hodiny), celý týždeň
  // sa rozbalí kliknutím. Rozbalené miesta si pamätáme medzi obnoveniami.
  const opened = new Set();
  const render = () => {
    const now = nowInObec();
    body.innerHTML = '';
    for (const place of places) {
      const st = statusNow(place, now, cfg);
      const todayHours = hoursOn(cfg, place, now.iso);
      const todayText = dayHours(todayHours);
      const summary = el('summary', { class: 'oh-head' }, [
        el('span', { class: 'oh-main' }, [
          el('span', { class: 'oh-name', text: place.name }),
          el('span', { class: 'oh-status', text: st.open === null ? st.text : `dnes ${todayText} · ${st.text.replace(/^(otvorené|zatvorené) · /, '')}` }),
        ]),
        el('span', {
          class: `badge oh-badge ${st.open ? 'is-open' : 'is-closed'}`,
          style: `--badge-color: ${st.open ? 'var(--status-good)' : st.open === null ? 'var(--status-warning)' : 'var(--status-critical)'}`,
          text: st.open ? 'otvorené' : st.open === null ? 'overte si' : 'zatvorené',
        }),
      ]);
      const week = el('ul', { class: 'oh-week' });
      place.week.forEach((entry, i) => {
        week.appendChild(el('li', { class: i === now.day && todayHours.kind === 'normal' ? 'oh-today' : '' }, [
          el('span', { class: 'oh-day', text: SHORT[entry.d] || entry.d }),
          el('span', { class: 'oh-time', text: dayHours(entry) }),
        ]));
      });
      // mimoriadne hodiny: dnešné a najbližšie dva týždne
      const special = Object.keys(place.special || {}).filter(d => d >= now.iso && d <= addDays(now.iso, 14)).sort();
      const specialList = special.length ? el('ul', { class: 'oh-week' }, special.map(d => el('li', { class: d === now.iso ? 'oh-today' : '' }, [
        el('span', { class: 'oh-day', text: `${SHORT[place.week[weekday(d)].d]} ${shortDate(d)}` }),
        el('span', { class: 'oh-time', text: dayHours({ int: place.special[d] }) }),
      ]))) : null;
      const block = el('details', { class: 'oh-place' }, [
        summary,
        place.subtitle ? el('div', { class: 'oh-sub', text: place.subtitle }) : null,
        specialList ? el('div', { class: 'oh-sub', text: 'Mimoriadne hodiny' }) : null,
        specialList,
        specialList ? el('div', { class: 'oh-sub', text: 'Bežný týždeň' }) : null,
        week,
      ].filter(Boolean));
      if (opened.has(place.name)) block.open = true;
      block.addEventListener('toggle', () => {
        if (block.open) opened.add(place.name); else opened.delete(place.name);
      });
      if (place.url) {
        block.appendChild(el('a', {
          class: 'oh-link', href: place.url, target: '_blank', rel: 'noopener', text: 'zdroj →',
        }));
      }
      body.appendChild(block);
    }
    body.appendChild(el('p', { class: 'chart-caption', text: 'Kliknutím na riadok sa zobrazí bežný týždeň. Cez sviatky a dovolenky sa hodiny môžu líšiť.' }));
  };

  every(60 * 1000, render);
  setStatus('hours', 'z verejných zdrojov');
}
