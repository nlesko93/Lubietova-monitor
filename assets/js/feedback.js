// Spätná väzba od návštevníkov a súkromný prehľad pre správcu stránky.
//
// Formulár je anonymný (kontakt je nepovinný). Správy sa ukladajú v službe
// na Cloudflare (tá istá ako pre upozornenia) — nie sú verejné. Správca ich
// otvorí cez odkaz #spravca s heslom (repo secret ADMIN_PASSWORD) a môže si
// zapnúť upozornenie na každú novú správu.
import { el, loadData } from './util.js';
import { barChart } from './charts.js';

const OWNER = 'lubietova.owner';
const KINDS = [['napad', '💡 Nápad / návrh'], ['chyba', '🐞 Niečo nefunguje'], ['udaje', '📊 Chýbajúce alebo nesprávne údaje'], ['ine', '💬 Iné']];

let svc = null;
const service = async () => {
  if (svc) return svc;
  try { svc = await loadData('push'); } catch { svc = {}; }
  return svc;
};
const getOwner = () => { try { return localStorage.getItem(OWNER) || ''; } catch { return ''; } };
const setOwner = v => { try { v ? localStorage.setItem(OWNER, v) : localStorage.removeItem(OWNER); } catch { /* ignore */ } };
const sha256 = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');

async function call(path, { method = 'GET', body, owner } = {}) {
  const { url } = await service();
  const headers = { 'Content-Type': 'application/json' };
  if (owner) headers.Authorization = `Bearer ${owner}`;
  const r = await fetch(url + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.ok === false) { const e = new Error(d.error || `HTTP ${r.status}`); e.status = r.status; throw e; }
  return d;
}

// --- formulár pre návštevníkov ------------------------------------------
function openFeedback() {
  const dlg = document.getElementById('feedback');
  const form = dlg.querySelector('form.fb-form');
  const out = dlg.querySelector('.fb-result');
  form.hidden = false;
  out.textContent = '';
  dlg.showModal();
  form.querySelector('textarea').focus();
}

async function submitFeedback(e) {
  e.preventDefault();
  const form = e.currentTarget;
  const dlg = document.getElementById('feedback');
  const out = dlg.querySelector('.fb-result');
  const btn = form.querySelector('button[type=submit]');
  const data = Object.fromEntries(new FormData(form));
  if ((data.text || '').trim().length < 3) { out.textContent = 'Napíš prosím aspoň pár slov.'; return; }
  btn.disabled = true;
  out.textContent = 'Odosielam…';
  try {
    await call('/feedback', { method: 'POST', body: { ...data, page: location.hash || '' } });
    form.reset();
    form.hidden = true;
    out.innerHTML = '<b>Ďakujeme!</b> Správa bola odoslaná.';
  } catch (err) {
    out.textContent = err.status === 429 ? err.message : `Odoslanie sa nepodarilo (${err.message}). Skús to prosím neskôr.`;
  }
  btn.disabled = false;
}

// --- prehľad pre správcu ---------------------------------------------------
// Návštevnosť: počet zariadení za deň / mesiac (anonymné súčty z Workera).
async function renderStats(box, key) {
  const { stats } = await service();
  if (!stats) return;
  let d;
  try { d = await call('/owner/stats', { owner: key }); }
  catch (err) { box.appendChild(el('p', { class: 'set-note', text: `Návštevnosť sa nepodarilo načítať (${err.message}).` })); return; }
  const zero = { app: 0, web: 0 };
  const day = d.days.find(x => x.k === d.today) || zero;
  const month = d.months.find(x => x.k === d.today.slice(0, 7)) || zero;
  const tile = (label, value, sub) => el('div', { class: 'tile' }, [
    el('div', { class: 'label', text: label }), el('div', { class: 'value', text: String(value) }), el('div', { class: 'sub', text: sub }),
  ]);
  const split = x => `aplikácia ${x.app} · prehliadač ${x.web}`;
  box.append(
    el('h3', { class: 'sub-title', text: 'Návštevnosť (zariadenia)' }),
    el('div', { class: 'tiles' }, [
      tile('Dnes', day.app + day.web, split(day)),
      tile('Tento mesiac', month.app + month.web, split(month)),
      tile('Upozornenia', d.subs, 'zapnuté teraz'),
    ]));
  if (d.since) {
    // súvislý rad posledných 30 dní (dni bez návštev = 0)
    const from = Math.max(Date.parse(d.since), Date.parse(d.today) - 29 * 86400e3);
    const rows = [];
    for (let t = from; t <= Date.parse(d.today); t += 86400e3) {
      const k = new Date(t).toISOString().slice(0, 10);
      rows.push({ k, ...(d.days.find(x => x.k === k) || zero) });
    }
    if (rows.length > 1) {
      const chart = el('div');
      box.appendChild(chart);
      barChart(chart, rows.map(x => ({
        label: `${+x.k.slice(8)}. ${+x.k.slice(5, 7)}.`, value: x.app + x.web,
        tooltip: `<div class="tt-title">${+x.k.slice(8)}. ${+x.k.slice(5, 7)}.</div><div class="tt-row">Spolu: <b>${x.app + x.web}</b></div><div class="tt-row">${split(x)}</div>`,
      })), { height: 130 });
    }
    if (d.months.length > 1) {
      box.appendChild(el('details', { class: 'more-rows' }, [
        el('summary', { text: 'Po mesiacoch' }),
        ...d.months.map(x => el('p', { class: 'set-note', text: `${+x.k.slice(5)}/${x.k.slice(0, 4)}: ${x.app + x.web} (${split(x)})` })),
      ]));
    }
  }
  box.appendChild(el('p', { class: 'set-note', text: `${d.since ? `Počíta sa od ${new Date(`${d.since}T12:00:00`).toLocaleDateString('sk-SK')}. ` : 'Zatiaľ žiadna návšteva. '}Zariadenia, nie ľudia, čísla sú približné.` }));
}

async function renderOwner() {
  const box = document.getElementById('owner-body');
  box.innerHTML = '';
  const key = getOwner();
  if (!key) {
    const input = el('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Heslo správcu', 'aria-label': 'Heslo správcu' });
    const msg = el('p', { class: 'set-note', 'aria-live': 'polite' });
    const f = el('form', { class: 'owner-login' }, [input, el('button', { class: 'btn-primary', type: 'submit', text: 'Prihlásiť' })]);
    f.addEventListener('submit', async ev => {
      ev.preventDefault();
      msg.textContent = 'Overujem…';
      const h = await sha256(input.value);
      try { await call('/owner/feedback', { owner: h }); setOwner(h); renderOwner(); }
      catch (err) { msg.textContent = err.status === 401 ? 'Nesprávne heslo.' : `Chyba: ${err.message}`; }
    });
    box.append(el('p', { class: 'set-note', text: 'Spätná väzba je súkromná — prečítať ju môže len správca stránky.' }), f, msg);
    input.focus();
    return;
  }
  box.appendChild(el('p', { class: 'set-note', text: 'Načítavam…' }));
  let items;
  try { items = (await call('/owner/feedback', { owner: key })).items; }
  catch (err) {
    if (err.status === 401) { setOwner(''); return renderOwner(); }
    box.innerHTML = '';
    box.appendChild(el('p', { class: 'set-note', text: `Nepodarilo sa načítať (${err.message}).` }));
    return;
  }
  box.innerHTML = '';
  const kindLabel = Object.fromEntries(KINDS);
  const fmt = new Intl.DateTimeFormat('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const statsBox = el('div', { class: 'owner-stats' });
  box.appendChild(statsBox);
  renderStats(statsBox, key);
  box.appendChild(el('h3', { class: 'sub-title', text: 'Spätná väzba' }));
  box.appendChild(el('p', { class: 'set-note', text: items.length ? `Správ: ${items.length}` : 'Zatiaľ žiadna spätná väzba.' }));
  const ul = el('ul', { class: 'fb-list' });
  for (const it of items) {
    const del = el('button', { class: 'linklike', type: 'button', text: 'Zmazať' });
    const li = el('li', { class: 'fb-item' }, [
      el('div', { class: 'item-meta', text: [fmt.format(new Date(it.ts)), kindLabel[it.kind] || it.kind, it.page || null].filter(Boolean).join(' · ') }),
      el('p', { class: 'fb-text', text: it.text }),
      it.contact ? el('div', { class: 'fb-contact', text: `Kontakt: ${it.contact}` }) : null,
      del,
    ]);
    del.addEventListener('click', async () => {
      if (!confirm('Zmazať túto správu?')) return;
      del.disabled = true;
      try { await call('/owner/feedback/delete', { method: 'POST', owner: key, body: { ids: [it.id] } }); li.remove(); }
      catch (err) { alert(`Nepodarilo sa zmazať (${err.message}).`); del.disabled = false; }
    });
    ul.appendChild(li);
  }
  box.appendChild(ul);

  // upozornenia na novú spätnú väzbu na toto zariadenie
  const note = el('p', { class: 'set-note', 'aria-live': 'polite' });
  const notifyBtn = el('button', { class: 'btn-secondary', type: 'button', text: '🔔 Upozorniť na nové správy' });
  notifyBtn.addEventListener('click', async () => {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    const sub = reg && 'PushManager' in window ? await reg.pushManager.getSubscription() : null;
    if (!sub) { note.innerHTML = 'Najprv zapni upozornenia v nastaveniach <b>⚙</b> (stačí aj bez tém) a potom ťukni sem znova.'; return; }
    try { await call('/owner/subscribe', { method: 'POST', owner: key, body: { subscription: sub.toJSON() } }); note.textContent = 'Hotovo ✓ — nová spätná väzba ti príde ako upozornenie (s oneskorením do hodiny).'; }
    catch (err) { note.textContent = `Nepodarilo sa (${err.message}).`; }
  });
  const logout = el('button', { class: 'btn-secondary', type: 'button', text: 'Odhlásiť' });
  logout.addEventListener('click', () => { setOwner(''); renderOwner(); });
  box.append(el('div', { class: 'set-actions' }, [notifyBtn, logout]), note);
}

function openOwner() {
  document.getElementById('settings')?.close();
  document.getElementById('owner').showModal();
  renderOwner();
}

export async function initFeedback() {
  const s = await service();
  const on = !!(s.enabled && s.url && s.feedback);
  document.querySelectorAll('[data-feedback]').forEach(b => {
    b.hidden = !on;
    b.addEventListener('click', () => { document.getElementById('settings')?.close(); openFeedback(); });
  });
  const ownerLink = document.getElementById('owner-link');
  if (ownerLink) ownerLink.hidden = !on;
  if (!on) return;
  const sel = document.querySelector('#feedback select[name=kind]');
  for (const [k, label] of KINDS) sel.appendChild(el('option', { value: k, text: label }));
  document.querySelector('#feedback form.fb-form').addEventListener('submit', submitFeedback);
  document.getElementById('owner-link')?.addEventListener('click', e => { e.preventDefault(); openOwner(); });
  const check = () => { if (location.hash === '#spravca') { openOwner(); history.replaceState(null, '', location.pathname + location.search); } };
  window.addEventListener('hashchange', check);
  check();
}
