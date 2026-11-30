// Pomôcky pre Cloudflare API a spoločné nastavenia notifikácií.
// Jediný potrebný repo secret: CLOUDFLARE_API_TOKEN (šablóna „Edit Cloudflare
// Workers"). Účet aj adresa sa zistia z API; kľúč, ktorým sa Actions
// preukazuje Workeru (SEND_KEY), sa z tokenu odvodí — netreba ďalší secret.
import crypto from 'node:crypto';

export const SCRIPT = 'lubietova-push';
export const KV_TITLE = 'lubietova-push-subs';
const API = 'https://api.cloudflare.com/client/v4';

export const token = () => process.env.CLOUDFLARE_API_TOKEN || '';
export const sendKey = () => crypto.createHash('sha256').update(`lubietova-push|${token()}`).digest('hex');

export async function cf(path, { method = 'GET', body, form } = {}) {
  const headers = { Authorization: `Bearer ${token()}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, {
    method, headers, body: form || (body !== undefined ? JSON.stringify(body) : undefined),
    signal: AbortSignal.timeout(30000),
  });
  let data;
  try { data = await res.json(); } catch { data = { success: false, errors: [{ message: `HTTP ${res.status}` }] }; }
  if (!data.success) {
    const err = new Error(`Cloudflare ${method} ${path.replace(/[0-9a-f]{32}/g, '…')}: ${(data.errors || []).map(e => `${e.code || ''} ${e.message}`).join('; ') || res.status}`);
    err.codes = (data.errors || []).map(e => e.code);
    err.status = res.status;
    throw err;
  }
  return data.result;
}

export async function accountId() {
  if (process.env.CLOUDFLARE_ACCOUNT_ID) return process.env.CLOUDFLARE_ACCOUNT_ID;
  const accounts = await cf('/accounts?per_page=5');
  if (!accounts?.length) throw new Error('token nemá prístup k žiadnemu účtu Cloudflare');
  return accounts[0].id;
}

// subdoména <niečo>.workers.dev; nový účet ju ešte nemusí mať
export async function workersSubdomain(acc, create = false) {
  try {
    const r = await cf(`/accounts/${acc}/workers/subdomain`);
    if (r?.subdomain) return r.subdomain;
  } catch (e) {
    if (!create) throw e;
  }
  if (!create) throw new Error('účet nemá workers.dev subdoménu');
  const name = `lubietova-${acc.slice(0, 6)}`;
  const r = await cf(`/accounts/${acc}/workers/subdomain`, { method: 'PUT', body: { subdomain: name } });
  console.log(`  push: vytvorená subdoména ${r.subdomain}.workers.dev`);
  return r.subdomain;
}

export const workerUrl = sub => `https://${SCRIPT}.${sub}.workers.dev`;
