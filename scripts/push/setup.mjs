// Pripraví službu pre notifikácie a zapíše jej adresu do data/push.json
// (z neho ju číta stránka). Ak Worker na Cloudflare chýba alebo má inú
// verziu než worker/index.js, nasadí ho — vrátane KV úložiska a subdomény.
// Bez secretu CLOUDFLARE_API_TOKEN len zapíše, že notifikácie nie sú zapnuté.
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { writeResult, reuseDeployed, CONFIG, ROOT } from '../fetch/lib.mjs';
import { cf, token, sendKey, accountId, workersSubdomain, workerUrl, SCRIPT, KV_TITLE } from './cf.mjs';

const COMPAT_DATE = '2025-09-01';
const DO_TAG = 'v1';                 // verzia databázy počítadla (migrácia Durable Object)
const CRONS = ['17,47 * * * *'];   // spúšťač obnovy dát (worker → scheduled)

async function main() {
  if (!token()) {
    await writeResult('push', { enabled: false, reason: 'Notifikácie zatiaľ nie sú nastavené.' });
    console.log('  push: secret CLOUDFLARE_API_TOKEN nie je nastavený — notifikácie vypnuté');
    return;
  }
  const source = await readFile(`${ROOT}worker/index.js`, 'utf8');
  const site = new URL(CONFIG.siteUrl);
  const origins = [site.origin, 'http://localhost:8765'].join(',');
  // heslo správcu (repo secret ADMIN_PASSWORD): prehliadač posiela SHA-256 hesla,
  // Worker si drží len SHA-256 z toho — samotné heslo nikde neleží
  const pass = process.env.ADMIN_PASSWORD || '';
  const sha = x => crypto.createHash('sha256').update(x).digest('hex');
  const ownerKey = pass ? sha(sha(pass)) : '';
  if (!pass) console.log('  push: secret ADMIN_PASSWORD nie je nastavený — formulár spätnej väzby bude skrytý');
  // spúšťač: token s právom spúšťať Actions (repo secret TRIGGER_TOKEN)
  const ghToken = (process.env.TRIGGER_TOKEN || '').trim();
  const gh = { repo: process.env.GITHUB_REPOSITORY || '', ref: process.env.GITHUB_REF_NAME || '' };
  console.log(ghToken ? '  push: spúšťač obnovy je zapnutý' : '  push: secret TRIGGER_TOKEN nie je nastavený — pravidelné spúšťanie je vypnuté');
  const version = crypto.createHash('sha256').update(`${source}|${origins}|${sendKey()}|${ownerKey}|${COMPAT_DATE}|${site.href}|${gh.repo}|${gh.ref}|${sha(ghToken)}|${DO_TAG}`).digest('hex').slice(0, 12);

  const acc = await accountId();
  const sub = await workersSubdomain(acc, true);
  const url = workerUrl(sub);

  let current = null;
  try {
    const r = await fetch(`${url}/config`, { signal: AbortSignal.timeout(10000) });
    if (r.ok) current = await r.json();
  } catch { /* ešte nebeží */ }

  if (current?.version === version) {
    console.log(`  push: služba beží (verzia ${version})`);
  } else {
    console.log(`  push: nasadzujem službu (${current ? `verzia ${current.version} → ${version}` : 'prvé nasadenie'})`);
    // KV úložisko odberov
    const spaces = await cf(`/accounts/${acc}/storage/kv/namespaces?per_page=100`);
    let ns = spaces.find(n => n.title === KV_TITLE);
    if (!ns) {
      ns = await cf(`/accounts/${acc}/storage/kv/namespaces`, { method: 'POST', body: { title: KV_TITLE } });
      console.log('  push: vytvorené KV úložisko');
    }
    // databáza počítadla sa zakladá len raz (Cloudflare si pamätá značku migrácie)
    let tag = null;
    try { tag = (await cf(`/accounts/${acc}/workers/services/${SCRIPT}`))?.default_environment?.script?.migration_tag || null; }
    catch (e) { if (e.status !== 404) throw e; }
    // nahratie skriptu s väzbami
    const metadata = {
      main_module: 'index.js',
      compatibility_date: COMPAT_DATE,
      ...(tag === DO_TAG ? {} : { migrations: { ...(tag ? { old_tag: tag } : {}), new_tag: DO_TAG, steps: [{ new_sqlite_classes: ['Counter'] }] } }),
      bindings: [
        { type: 'kv_namespace', name: 'SUBS', namespace_id: ns.id },
        { type: 'durable_object_namespace', name: 'COUNTER', class_name: 'Counter' },
        { type: 'secret_text', name: 'SEND_KEY', text: sendKey() },
        { type: 'plain_text', name: 'ALLOWED_ORIGINS', text: origins },
        { type: 'plain_text', name: 'VERSION', text: version },
        { type: 'plain_text', name: 'SITE', text: site.href },
        { type: 'plain_text', name: 'GH_REPO', text: gh.repo },
        { type: 'plain_text', name: 'GH_REF', text: gh.ref },
        ...(ghToken ? [{ type: 'secret_text', name: 'GH_TOKEN', text: ghToken }] : []),
        ...(ownerKey ? [{ type: 'secret_text', name: 'OWNER_KEY', text: ownerKey }] : []),
      ],
    };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('index.js', new Blob([source], { type: 'application/javascript+module' }), 'index.js');
    await cf(`/accounts/${acc}/workers/scripts/${SCRIPT}`, { method: 'PUT', form });
    await cf(`/accounts/${acc}/workers/scripts/${SCRIPT}/subdomain`, { method: 'POST', body: { enabled: true, previews_enabled: false } });
    console.log('  push: skript nahratý, workers.dev zapnuté');

    // počkaj, kým nová verzia odpovedá (nová subdoména môže chvíľu trvať)
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 5000));
      try {
        const r = await fetch(`${url}/config`, { signal: AbortSignal.timeout(10000) });
        if (r.ok && (await r.json()).version === version) { current = { version }; break; }
      } catch { /* ešte nie */ }
    }
    console.log(current?.version === version ? '  push: služba odpovedá ✓' : '  push: služba zatiaľ neodpovedá (DNS novej subdomény môže trvať pár minút)');
  }
  await writeResult('push', { enabled: true, url, feedback: !!ownerKey, stats: true });

  // časovač; jeho chyba nesmie vypnúť notifikácie
  try {
    const path = `/accounts/${acc}/workers/scripts/${SCRIPT}/schedules`;
    const have = ((await cf(path))?.schedules || []).map(s => s.cron);
    if (have.join() !== CRONS.join()) {
      await cf(path, { method: 'PUT', body: CRONS.map(cron => ({ cron })) });
      console.log(`  push: časovač nastavený (${CRONS.join(', ')})`);
    } else console.log(`  push: časovač beží (${have.join(', ')})`);
  } catch (e) { console.error(`  push: časovač sa nepodarilo nastaviť — ${e.message}`); }
}

try {
  await main();
} catch (e) {
  console.error(`  push: ${e.message}`);
  if (!(await reuseDeployed('push', e))) await writeResult('push', { enabled: false, reason: 'Služba pre notifikácie je dočasne nedostupná.', error: e.message.slice(0, 300) });
}
