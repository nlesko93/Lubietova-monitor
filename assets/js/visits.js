// Anonymné počítadlo návštev. Na server ide len „+1" s údajom, či je stránka
// otvorená ako nainštalovaná aplikácia. Žiadny identifikátor, cookies ani IP:
// to, že dnes (a tento mesiac) už bol započítaný, si pamätá len prehliadač.
import { loadData, todayIso } from './util.js';

const KEY = 'lubietova.counted';
let busy = false;

async function count() {
  if (busy || document.hidden || navigator.webdriver || /bot|crawl|spider|lighthouse|preview/i.test(navigator.userAgent)) return;
  const day = todayIso();
  let last;
  try {
    last = localStorage.getItem(KEY) || '';
    if (last === day) return;
    localStorage.setItem(KEY, last);   // bez úložiska by sa rátalo každé otvorenie → radšej vôbec
  } catch { return; }
  busy = true;
  try {
    const s = await loadData('push');
    if (!s.enabled || !s.url || !s.stats) return;
    const app = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    // text/plain = bez predbežnej CORS požiadavky
    const r = await fetch(`${s.url}/hit`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ app, month: last.slice(0, 7) !== day.slice(0, 7) }) });
    if (r.ok) localStorage.setItem(KEY, day);
  } catch { /* offline — započíta sa nabudúce */ } finally { busy = false; }
}

export function initVisits() {
  count();
  // aplikácia býva otvorená aj niekoľko dní bez opätovného načítania
  document.addEventListener('visibilitychange', count);
}
