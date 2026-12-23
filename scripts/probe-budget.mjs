// DOČASNÉ: výpis schváleného rozpočtu z úradnej tabule (odstráni sa po overení).
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const B = 'https://www.lubietova.sk', P = `${B}/zverejnovanie/uradna-tabula/schvaleny-rozpocet-2027-2029-521.html`;
const ua = { headers: { 'user-agent': 'LubietovaMonitor/1.0' }, signal: AbortSignal.timeout(60000) };
const html = await (await fetch(P, ua)).text();
const links = [...html.matchAll(/href="([^"]*download[^"]*|[^"]*\.pdf[^"]*)"/gi)].map(m => m[1].replace(/&amp;/g, '&'));
console.log('odkazy', JSON.stringify([...new Set(links)]));
for (const [i, l] of [...new Set(links)].slice(0, 1).entries()) {
  try {
    const r = await fetch(new URL(l, B), ua);
    const f = `/tmp/rozpocet-${i}.pdf`;
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    const t = execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8', maxBuffer: 2e7 });
    console.log(`=== ${i} ${l} (${t.length} znakov)`);
    console.log(t.slice(86000).replace(/ {3,}/g, "  "));
  } catch (e) { console.log(i, l, e.message); }
}
