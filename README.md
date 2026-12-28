# Ľubietová naživo 🛰️

### 👉 Beží tu: **<https://nlesko93.github.io/Lubietova-monitor/>**

[![Otvoriť dashboard](https://img.shields.io/badge/Otvori%C5%A5-dashboard-2f7d4f?style=for-the-badge)](https://nlesko93.github.io/Lubietova-monitor/)

Nezávislý „živý" prehľad obce **Ľubietová** (okres Banská Bystrica) —
všetky voľne dostupné (OSINT) údaje o obci na jednom mieste, v reálnom čase.
Svetlá, prírodná téma je predvolená; tmavý „mission-control" režim je na
prepínač (aj podľa nastavenia systému).

## Čo zobrazuje

### 🚌 Doprava a cesta
| Karta | Zdroj | Obnovovanie |
|---|---|---|
| Autobusy — linka 610 (odchody + polohy na mape po ceste) | [SAD Zvolen](https://www.sadzv.sk/) PDF cestovné poriadky (`pdftotext`) + [OSRM](https://project-osrm.org/) geometria cesty | pri behu Actions + výpočet polôh v prehliadači |
| Cesta do Banskej Bystrice (čas, vzdialenosť, živé mapy) | [OSRM](https://project-osrm.org/) + odkazy na Google/Waze | pri behu Actions |

### 🏛 Obec a samospráva
| Karta | Zdroj | Obnovovanie |
|---|---|---|
| Zber odpadu | ročný harmonogram obce v `config.json → wasteSchedule` (dni podľa mesiacov; vzniká z neho aj súbor `data/zber-odpadu-lubietova-<rok>.ics` na import do kalendára) + Google Calendar ICS | statické / pri behu Actions |
| Odstávky elektriny | [SSD](https://www.ssd.sk/) / oznamy obce | pri behu Actions |
| Otváracie hodiny (obecný úrad, pošta, Jednota, lekáreň) | statické v `config.json` + „otvorené teraz" v prehliadači | 1 min (výpočet) |
| Bohoslužby — katolícke (čas, úmysel, kňaz, celá farnosť) + farské oznamy; evanjelické služby Božie (pravidelný rozpis, kontakt, odkaz na Facebook zboru) | [medzibrod.fara.sk](https://medzibrod.fara.sk/) (RSS kalendár + blog; Ľubietová je filiálka farnosti Medzibrod), [ecav.sk](https://ecav.sk/zapadny-distrikt/zvolensky-seniorat/lubietova) | pri každom behu |
| Úradná tabuľa, oznamy, podujatia a dokumenty zastupiteľstva | [lubietova.sk](https://www.lubietova.sk/) | pri každom behu |
| Správy o obci | Google News RSS | pri behu Actions |
| Voľby v obci (komunálne 2026 — starosta + všetci kandidáti na poslancov, NRSR 2023, prezident 2024, EP 2024, komunálne 2022) | [volby.statistics.sk](https://volby.statistics.sk/) (CSV exporty) + statická záloha v `config.json` | pri behu Actions |
| Zmluvy obce, Obecných lesov a Obecnej píly — kde sú objednávateľom aj dodávateľom, zmluvy medzi sebou, ročné súčty, najväčší dodávatelia, skrytie hrobových miest | [CRZ](https://www.crz.gov.sk/) | 3 h |
| Hospodárenie obce, Obecných lesov a Obecnej píly — výnosy / čistý obrat, výsledok hospodárenia, majetok po rokoch | [RegisterUZ](https://www.registeruz.sk/) | denne |
| Počet obyvateľov + pohyb obyvateľstva | [ŠÚ SR DataCube](https://data.statistics.sk/) | pri behu Actions |

### 🌤 Počasie a príroda
| Karta | Zdroj | Obnovovanie |
|---|---|---|
| Počasie + 48 h graf + 7-dňová predpoveď | [Open-Meteo](https://open-meteo.com/) | 15 min (live) |
| Kvalita ovzdušia — meranie zo senzora v obci (ak je dostupný), inak model | [AirGradient](https://www.airgradient.com/map/) verejné senzory / vlastný senzor cez secret `AIRGRADIENT_TOKEN`, [Sensor.Community](https://sensor.community/), model [Open-Meteo/CAMS](https://open-meteo.com/) | senzor pri každom behu, model 20 min |
| Meteorologické výstrahy pre okres | [Meteoalarm](https://meteoalarm.org/) | pri behu Actions |
| Vodné stavy riek | [SHMÚ](https://www.shmu.sk/) | pri behu Actions |
| Zemetrasenia do 150 km | [USGS](https://earthquake.usgs.gov/) | 30 min (live) |

### 🛰 Nebo nad obcou
| Karta | Zdroj | Obnovovanie |
|---|---|---|
| Lietadlá nad obcou (živá mapa + zoznam) | [adsb.lol](https://adsb.lol/), [airplanes.live](https://airplanes.live/) | 45 s (live) |
| Satelity nad obzorom + typ/účel + odkaz na detaily | [CelesTrak](https://celestrak.org/) TLE + SGP4 v prehliadači, [N2YO](https://www.n2yo.com/) | 10 s (výpočet) |
| Obloha teraz (slnko, mesiac, planéty, Kp index) | astronomy-engine + [NOAA SWPC](https://www.swpc.noaa.gov/) | 30 s (výpočet) |

### 📷 Ďalšie
| Karta | Zdroj | Obnovovanie |
|---|---|---|
| Webkamery v okolí (Donovaly, Slovenská Ľupča…) | konfigurovateľné v `config.json` | 1 min (obnova snímky) |
| Fotogaléria obce | [Wikimedia Commons](https://commons.wikimedia.org/) | pri načítaní |
| Šport — FK Baník Ľubietová | odkazy na [Futbalnet](https://sportnet.sme.sk/futbalnet/) (tabuľka, výsledky, súpiska) | statické odkazy |
| Inzeráty v okolí — PSČ 976 55 | [Bazoš.sk](https://www.bazos.sk/) | pri behu Actions |

## Podujatia v obci

Akcie (Mikuláš, trhy, koncerty…) sa zadávajú ručne do [`events.json`](events.json):

```json
{ "title": "Vianočné remeselné trhy", "date": "2026-12-12", "time": "15:00", "end": "18:00",
  "place": "Ľubietovský park", "note": "…", "organizer": "…", "source": "Facebook — Priatelia Ľubietovej" }
```

Karta ukazuje len nadchádzajúce podujatia (po skončení sa samy skryjú) a pás
„Dnes v obci" upozorní na najbližšie, ak je do 14 dní.

## Mimoriadne otváracie hodiny

V `config.json → openingHours` má miesto voliteľné `special` (dátum → hodiny, `[]` =
zatvorené). Má prednosť pred sviatkami aj bežným týždňom:

```json
"special": { "2026-12-24": [["5:30", "11:00"]], "2026-12-25": [] }
```

## Prispôsobenie a upozornenia

Tlačidlo **⚙** v hlavičke otvorí nastavenia. Bez registrácie — všetko je anonymné:

- **Panely a dlaždice** sa dajú skryť (aj krížikom × v hlavičke karty). Voľba sa
  pamätá len v prehliadači na danom zariadení (`localStorage`).
- **Push upozornenia** podľa tém: zber odpadu (deň pred vývozom od 17 h; bez spúšťača už od 12 h), podujatia,
  výstrahy SHMÚ, odstávky elektriny, úradná tabuľa a oznamy obce, farské oznamy,
  zhoršené ovzdušie z vlastného snímača. Na iPhone fungujú len v aplikácii
  pridanej na plochu (iOS 16.4+).

Ako to funguje:

```
prehliadač ──odber (anonymná adresa + témy)──▶ Cloudflare Worker (worker/index.js, KV)
GitHub Actions ──načíta odbery a VAPID kľúč──▶ zašifruje a pošle ──▶ push služba prehliadača
```

- `worker/index.js` — malá služba: uchováva odbery a VAPID kľúč, nič neposiela.
- `scripts/push/setup.mjs` — v každom behu Actions overí, že služba beží v aktuálnej
  verzii; ak nie, sama ju nasadí (KV úložisko, skript, workers.dev adresa) a adresu
  zapíše do `data/push.json`.
- `scripts/push/notify.mjs` — po nasadení stránky z dát zistí, čo je nové, a pošle
  upozornenia (`webpush.mjs`, bez knižníc). Odoslané si pamätá Worker, nič nepríde
  dvakrát. Výstrahy: rovnaký jav a stupeň najviac raz za deň začiatku, v noci
  (21–7 h) len červené. Hranica pre ovzdušie: `config.json → push.pm25Limit` (predvolene 50 µg/m³).

**Zapnutie (raz):** na [dash.cloudflare.com](https://dash.cloudflare.com) založ
bezplatný účet → *My Profile → API Tokens → Create Token* → šablóna
**Edit Cloudflare Workers** (Account Resources: tvoj účet, Zone Resources: All zones)
→ token ulož ako repo secret **`CLOUDFLARE_API_TOKEN`**. Zvyšok urobí najbližší beh Actions.

### Spätná väzba

Návštevníci môžu cez **⚙ → Napísať spätnú väzbu** (alebo odkaz v pätičke) poslať
správu — anonymne, kontakt je nepovinný. Správy sa ukladajú v tej istej službe na
Cloudflare, **nie sú verejné**, IP adresa sa neukladá (len krátkodobý odtlačok na
limit 5 správ za hodinu).

- Zapnutie: repo secret **`ADMIN_PASSWORD`** (vlastné heslo, ideálne dlhé). Bez neho
  je formulár skrytý.
- Čítanie: `…/Lubietova-monitor/#spravca` (alebo ⚙ → *Pre správcu stránky*), prihlásenie
  heslom. Tam sa dajú správy mazať a zapnúť **upozornenie na novú spätnú väzbu**
  na danom zariadení.

### Návštevnosť

Anonymné počítadlo v tej istej službe (`assets/js/visits.js` → `POST /hit`, Durable
Object `Counter`). Ukladajú sa len súčty zariadení za deň a mesiac, zvlášť aplikácia a
prehliadač. Bez identifikátorov, cookies a IP adries: že už bol započítaný, si pamätá
len prehliadač. Prehľad je v časti *Pre správcu stránky* (`#spravca`).

## Inštalácia ako aplikácia (PWA)

Stránku si môžeš pridať na plochu telefónu alebo počítača ako aplikáciu:
tlačidlo **⬇ Inštalovať** v hlavičke (Chrome, Edge, Android), na iPhone
v Safari cez **Zdieľať → Pridať na plochu**. Aplikácia sa otvára bez
lišty prehliadača a bez internetu ukáže posledný načítaný stav
(`manifest.webmanifest`, `sw.js`).

## Architektúra

- **Statická stránka** (vanilla JS, žiadny build) hosťovaná na **GitHub Pages**.
- **GitHub Actions** (`.github/workflows/update.yml`) stiahne dáta zo zdrojov
  bez CORS do `data/*.json` a nasadí čerstvý Pages artifact.
  Runner má `poppler-utils` (`pdftotext` na cestovné poriadky) a `unzip`
  (CSV zipy volieb).
- CORS-friendly API (počasie, lietadlá, zemetrasenia, satelity…) volá prehliadač
  priamo; polohy autobusov a satelitov sa počítajú v prehliadači.
- Každý zdroj zlyháva samostatne — výpadok jedného nezhodí dashboard. Karty
  bez dát sa zlúčia do riadku „nedostupné zdroje" a karty so starými dátami
  (viac než 3 h) sa označia.
- **Cache pomalých zdrojov:** účtovné závierky, voľby, demografia (24 h),
  cestovný poriadok (12 h), zmluvy a dráhy satelitov (3 h) sa neťahajú pri
  každom behu — ako cache slúži naposledy nasadená stránka (`lib.mjs → cached`).
  Vynútiť čerstvé stiahnutie: spustiť workflow ručne so zaškrtnutým „no_cache" alebo zvýšiť
  číslo verzie pri volaní `cached()`.

### Ako často sa dáta obnovujú

Workflow má tri pokusy za hodinu (`cron: '7,27,47 * * * *'`), ale GitHub
naplánované behy pri vyťažení odkladá alebo vynecháva — v praxi beží 1–6× denne
(typicky raz za 6–7 h, namerané v decembri 2026). Stránka preto v páse „Dnes v obci" ukazuje, kedy
prebehla posledná aktualizácia.

**Spoľahlivé hodinové obnovovanie** robí služba na Cloudflare (`worker/index.js →
scheduled`): každých 30 minút pozrie na `data/_meta.json` a ak sú dáta staršie než
50 minút, spustí tento workflow. Plánované behy GitHubu ostávajú ako záloha.

Zapnutie (raz):

1. Na GitHube vytvor *fine-grained personal access token* **len pre tento repozitár**
   s jediným oprávnením **Actions: Read and write**.
2. Ulož ho ako repo secret **`TRIGGER_TOKEN`**. Najbližší beh ho odovzdá službe na
   Cloudflare (tam je uložený ako secret).

Keď GitHub token odmietne (napr. vyprší), správca dostane raz za týždeň upozornenie
na zariadenie, kde má zapnuté upozornenia správcu.

Token nikdy neukladaj do repozitára.

## Lokálny vývoj

```bash
node scripts/fetch/all.mjs   # vygeneruje data/*.json (vyžaduje internet + pdftotext, unzip)
python3 -m http.server 8000  # alebo ľubovoľný statický server
```

Konfigurácia (súradnice, IČO, zastávky, webkamery, otváracie hodiny, voľby,
inzeráty, šport) je v [`config.json`](config.json).

---
Toto nie je oficiálna stránka obce Ľubietová. Všetky dáta pochádzajú
z verejne dostupných zdrojov uvedených vyššie.
