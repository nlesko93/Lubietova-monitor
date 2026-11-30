// Pripraví službu pre notifikácie a zapíše jej adresu do data/push.json
// (z neho ju číta stránka). Ak Worker na Cloudflare chýba alebo má inú
// verziu než worker/index.js, nasadí ho — vrátane KV úložiska a subdomény.
// Bez secretu CLOUDFLARE_API_TOKEN len zapíše, že notifikácie nie sú zapnuté.
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { writeResult, reuseDeployed, CONFIG, ROOT } from '../fetch/lib.mjs';
import { cf, token, sendKey, accountId, workersSubdomain, workerUrl, SCRIPT, KV_TITLE } from './cf.mjs';

const COMPAT_DATE = '2025-09-01';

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
  const version = crypto.createHash('sha256').update(`${source}|${origins}|${sendKey()}|${ownerKey}|${COMPAT_DATE}`).digest('hex').slice(0, 12);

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
    // nahratie skriptu s väzbami
    const metadata = {
      main_module: 'index.js',
      compatibility_date: COMPAT_DATE,
      bindings: [
        { type: 'kv_namespace', name: 'SUBS', namespace_id: ns.id },
        { type: 'secret_text', name: 'SEND_KEY', text: sendKey() },
        { type: 'plain_text', name: 'ALLOWED_ORIGINS', text: origins },
        { type: 'plain_text', name: 'VERSION', text: version },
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
  await writeResult('push', { enabled: true, url, feedback: !!ownerKey });
}

try {
  await main();
} catch (e) {
  console.error(`  push: ${e.message}`);
  if (!(await reuseDeployed('push', e))) await writeResult('push', { enabled: false, reason: 'Služba pre notifikácie je dočasne nedostupná.', error: e.message.slice(0, 300) });
}
