// Prispôsobenie stránky a push upozornenia — bez registrácie.
//
// Skryté panely a dlaždice si pamätá prehliadač (localStorage) len na tomto
// zariadení; na server sa nič neposiela. Pri upozorneniach sa do služby
// (Cloudflare Worker, adresa v data/push.json) uloží len anonymná adresa na
// doručenie, ktorú vytvorí prehliadač, a zvolené témy.
import { el, loadData } from './util.js';

const KEY = 'lubietova.prefs';
const TOPICS_KEY = 'lubietova.pushTopics';
export const TOPICS = [
  ['odpad', '🗑️ Zber odpadu', 'večer pred vývozom'],
  ['podujatia', '🎉 Podujatia v obci', 'nové akcie a pripomienka deň vopred'],
  ['vystrahy', '⚠️ Výstrahy SHMÚ', 'búrky, víchrica, poľadovica…'],
  ['elektrina', '⚡ Odstávky elektriny', ''],
  ['obec', '📋 Úradná tabuľa a oznamy obce', 'nové dokumenty, zastupiteľstvo'],
  ['kostol', '⛪ Farské oznamy', ''],
  ['ovzdusie', '🌫️ Zhoršené ovzdušie', 'snímač v obci, najviac raz denne'],
];
const DEFAULT_TOPICS = ['odpad', 'podujatia', 'vystrahy', 'elektrina', 'obec'];
const TILES = [
  ['weather', 'Počasie'], ['bus', 'Najbližší autobus'], ['waste', 'Zber odpadu'], ['event', 'Podujatie v obci'],
  ['open', 'Čo je otvorené'], ['church', 'Bohoslužba'], ['alerts', 'Výstrahy a odstávky'],
];

const read = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* súkromné okno */ } };

let prefs = { hidden: [], hiddenTiles: [], ...read(KEY, {}) };
const save = () => { write(KEY, prefs); apply(); };

const titleOf = node => (node.querySelector('h2')?.textContent || node.id).trim();
const panels = () => [...document.querySelectorAll('main > .today, main > .card, main .theme .card')];

// --- použitie nastavení ------------------------------------------------
function apply() {
  for (const p of panels()) p.classList.toggle('user-hidden', prefs.hidden.includes(p.id));
  let css = prefs.hiddenTiles.map(k => `#today-tiles [data-key="${k}"]{display:none!important}`).join('');
  // sekcia, v ktorej je všetko skryté, zmizne aj z navigácie
  document.querySelectorAll('main .theme').forEach(sec => {
    const cards = [...sec.querySelectorAll('.card')];
    const empty = cards.length && cards.every(c => c.classList.contains('user-hidden') || c.hidden);
    sec.classList.toggle('user-hidden', !!empty);
  });
  for (const id of [...prefs.hidden, ...[...document.querySelectorAll('main .theme.user-hidden')].map(s => s.id)]) {
    css += `#section-nav a[href="#${CSS.escape(id)}"]{display:none}`;
  }
  let style = document.getElementById('prefs-style');
  if (!style) { style = el('style', { id: 'prefs-style' }); document.head.appendChild(style); }
  style.textContent = css;
  renderHiddenBar();
  // Leaflet mapa po znovuzobrazení potrebuje prepočítať rozmer
  window.dispatchEvent(new Event('resize'));
}

function setHidden(id, on) {
  prefs.hidden = prefs.hidden.filter(x => x !== id);
  if (on) prefs.hidden.push(id);
  save();
}

function renderHiddenBar() {
  const bar = document.getElementById('hidden-panels');
  if (!bar) return;
  const hidden = panels().filter(p => prefs.hidden.includes(p.id));
  bar.hidden = !hidden.length && !prefs.hiddenTiles.length;
  bar.innerHTML = '';
  if (bar.hidden) return;
  const n = hidden.length + prefs.hiddenTiles.length;
  bar.append(
    el('span', { text: `🙈 Skryté (${n}): ${[...hidden.map(titleOf), ...prefs.hiddenTiles.map(k => TILES.find(t => t[0] === k)?.[1] || k)].join(' · ')}` }),
    el('button', { class: 'linklike', type: 'button', text: 'Zobraziť všetko' }),
    el('button', { class: 'linklike', type: 'button', text: 'Upraviť' }),
  );
  bar.children[1].addEventListener('click', () => { prefs = { ...prefs, hidden: [], hiddenTiles: [] }; save(); });
  bar.children[2].addEventListener('click', openSettings);
}

// --- dialóg ------------------------------------------------------------
const dialog = () => document.getElementById('settings');

function check(label, checked, onChange, hint) {
  const input = el('input', { type: 'checkbox' });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked, input));
  return el('label', { class: 'set-check' }, [input, el('span', {}, [label, hint ? el('small', { text: hint }) : null])]);
}

function renderPanels() {
  const box = document.getElementById('settings-panels');
  box.innerHTML = '';
  const groups = [['Hore', [document.getElementById('today'), document.getElementById('card-map')].filter(Boolean)]];
  document.querySelectorAll('main .theme').forEach(sec => {
    const cards = [...sec.querySelectorAll('.card')].filter(c => !c.hidden || prefs.hidden.includes(c.id));
    if (cards.length) groups.push([sec.querySelector('.theme-title')?.textContent.trim() || '', cards]);
  });
  for (const [name, cards] of groups) {
    box.appendChild(el('div', { class: 'set-group' }, [
      el('h4', { text: name }),
      ...cards.map(c => check(c.id === 'today' ? 'Pás „Dnes v obci"' : titleOf(c), !prefs.hidden.includes(c.id), on => setHidden(c.id, !on))),
    ]));
  }
  const tiles = document.getElementById('settings-tiles');
  tiles.innerHTML = '';
  for (const [k, label] of TILES) {
    tiles.appendChild(check(label, !prefs.hiddenTiles.includes(k), on => {
      prefs.hiddenTiles = prefs.hiddenTiles.filter(x => x !== k);
      if (!on) prefs.hiddenTiles.push(k);
      save();
    }));
  }
}

export function openSettings() {
  renderPanels();
  renderPush();
  dialog().showModal();
}

// --- push upozornenia --------------------------------------------------
const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
let service = null;   // { url } z data/push.json
const getService = async () => {
  if (service) return service;
  try { const d = await loadData('push'); service = d.enabled && d.url ? d : { enabled: false, reason: d.reason }; } catch { service = { enabled: false }; }
  return service;
};
const b64ToBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok || d.ok === false) throw new Error(d.error || `HTTP ${r.status}`); return d; });

async function currentSub() {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

async function subscribe(topics) {
  const svc = await getService();
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'denied' : 'Povolenie nebolo udelené.');
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await fetch(`${svc.url}/config`).then(r => r.json());
  let sub = await reg.pushManager.getSubscription();
  // odber so starým kľúčom služby treba obnoviť
  if (sub && sub.options?.applicationServerKey) {
    const old = new Uint8Array(sub.options.applicationServerKey);
    const now = b64ToBytes(publicKey);
    if (old.length !== now.length || old.some((b, i) => b !== now[i])) { await sub.unsubscribe(); sub = null; }
  }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  await post(`${svc.url}/subscribe`, { subscription: sub.toJSON(), topics });
  reg.showNotification('Upozornenia sú zapnuté ✓', {
    body: 'Takto budú vyzerať upozornenia z Ľubietovej. Témy zmeníš v nastaveniach ⚙️.',
    icon: 'assets/icons/icon-192.png', tag: 'welcome',
  });
}

async function unsubscribe() {
  const svc = await getService();
  const sub = await currentSub();
  if (!sub) return;
  try { await post(`${svc.url}/unsubscribe`, { endpoint: sub.endpoint }); } catch (e) { console.warn(e); }
  await sub.unsubscribe();
}

async function renderPush() {
  const box = document.getElementById('settings-push');
  const msg = (text, cls = '') => el('p', { class: `set-note ${cls}`, html: text });
  box.innerHTML = '';
  if (!supported()) {
    box.appendChild(msg(ios && !standalone()
      ? 'Na iPhone a iPad fungujú upozornenia len v nainštalovanej aplikácii: v Safari ťukni na <b>Zdieľať</b> → <b>Pridať na plochu</b> a otvor Ľubietovú z plochy (iOS 16.4 a novší).'
      : 'Tento prehliadač upozornenia nepodporuje.'));
    return;
  }
  const svc = await getService();
  if (!svc.enabled) { box.appendChild(msg(svc.reason || 'Upozornenia zatiaľ nie sú nastavené.')); return; }

  const sub = await currentSub();
  const on = !!sub && Notification.permission === 'granted';
  let topics = read(TOPICS_KEY, DEFAULT_TOPICS);
  const status = msg(on ? '✓ Upozornenia sú na tomto zariadení <b>zapnuté</b>.' : 'Vyber, o čom chceš dostávať upozornenia:', on ? 'is-on' : '');
  const feedback = el('p', { class: 'set-note set-feedback', 'aria-live': 'polite' });
  const list = el('div', { class: 'set-topics' }, TOPICS.map(([k, label, hint]) => check(label, topics.includes(k), async (checked, input) => {
    topics = checked ? [...new Set([...topics, k])] : topics.filter(t => t !== k);
    write(TOPICS_KEY, topics);
    if (!on) return;
    input.disabled = true;
    try { await post(`${svc.url}/subscribe`, { subscription: sub.toJSON(), topics }); feedback.textContent = 'Uložené ✓'; }
    catch (e) { feedback.textContent = `Nepodarilo sa uložiť (${e.message}).`; }
    input.disabled = false;
  }, hint)));
  const btn = el('button', { class: on ? 'btn-secondary' : 'btn-primary', type: 'button', text: on ? 'Vypnúť upozornenia' : '🔔 Zapnúť upozornenia' });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    feedback.textContent = on ? 'Vypínam…' : 'Zapínam…';
    try {
      if (on) await unsubscribe(); else await subscribe(topics);
      await renderPush();
    } catch (e) {
      feedback.innerHTML = e.message === 'denied'
        ? 'Upozornenia sú pre túto stránku v prehliadači <b>zablokované</b>. Povoľ ich v nastaveniach stránky (ikona zámku pri adrese) a skús znova.'
        : `Nepodarilo sa: ${e.message}`;
      btn.disabled = false;
    }
  });
  box.append(status, list, el('div', { class: 'set-actions' }, [btn]), feedback);
  if (ios && !standalone()) box.appendChild(msg('Na iPhone fungujú upozornenia len v aplikácii pridanej na plochu.'));
  if (Notification.permission === 'denied') feedback.innerHTML = 'Upozornenia sú pre túto stránku v prehliadači <b>zablokované</b> — povoľ ich v nastaveniach stránky.';
  box.appendChild(msg('Bez registrácie: uloží sa len anonymná adresa na doručenie a zvolené témy. Pri vypnutí sa zmaže.', 'set-small'));
}

// --- inicializácia -----------------------------------------------------
export function initPrefs() {
  // × v hlavičke každej karty
  for (const p of panels()) {
    const head = p.querySelector('.card-head');
    if (!head || head.querySelector('.card-hide')) continue;
    const b = el('button', { class: 'card-hide', type: 'button', title: 'Skryť panel', 'aria-label': `Skryť panel ${titleOf(p)}`, text: '×' });
    b.addEventListener('click', () => setHidden(p.id, true));
    head.appendChild(b);
  }
  document.getElementById('settings-btn')?.addEventListener('click', openSettings);
  document.getElementById('settings-reset')?.addEventListener('click', () => {
    prefs = { ...prefs, hidden: [], hiddenTiles: [] };
    save();
    renderPanels();
  });
  // odkaz z upozornenia na skrytú kartu → ukáž ju
  const reveal = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    if (id && prefs.hidden.includes(id)) setHidden(id, false);
  };
  window.addEventListener('hashchange', reveal);
  reveal();
  apply();
}
