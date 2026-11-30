// Web Push bez knižníc: šifrovanie obsahu (RFC 8291, aes128gcm) a podpis
// odosielateľa VAPID (RFC 8292) len pomocou node:crypto.
import crypto from 'node:crypto';

const b64u = buf => Buffer.from(buf).toString('base64url');
const fromB64u = s => Buffer.from(String(s).replace(/=+$/, ''), 'base64url');

// Zašifruje payload pre jeden odber. Vracia telo požiadavky (Buffer).
export function encrypt(payload, p256dh, authSecret) {
  const uaPublic = fromB64u(p256dh);
  const auth = fromB64u(authSecret);
  if (uaPublic.length !== 65 || auth.length !== 16) throw new Error('neplatné kľúče odberu');

  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  // jeden záznam: obsah + oddeľovač 0x02 (posledný záznam), bez výplne
  const plain = Buffer.concat([Buffer.from(payload), Buffer.from([2])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

// VAPID: JWT podpísaný ES256 súkromným kľúčom (JWK z Workera).
export function vapidHeader(endpoint, vapid, subject) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: vapid.privateJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${vapid.publicKey}`;
}

// Odošle jedno upozornenie. Vracia HTTP stav push služby
// (201 = doručené do fronty, 404/410 = odber už neexistuje).
export async function sendPush(sub, payload, vapid, { subject, ttl = 12 * 3600, urgency = 'normal', topic } = {}) {
  const body = encrypt(JSON.stringify(payload), sub.k.p256dh, sub.k.auth);
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Content-Encoding': 'aes128gcm',
    TTL: String(ttl),
    Urgency: urgency,
    Authorization: vapidHeader(sub.e, vapid, subject),
  };
  // Topic hlavička: rovnaké upozornenie poslané znova nahradí nedoručenú kópiu
  if (topic) headers.Topic = topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  const res = await fetch(sub.e, { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) });
  return res.status;
}
