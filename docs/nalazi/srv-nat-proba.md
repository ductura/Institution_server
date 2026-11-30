# SRV-NAT-PROBA: učionica iza jedne adrese, determinirani testovi ograničenja

Samo mjerenje i dokumentacija. Pragovi nisu mijenjani. Test: `tests/load/nat/nat.test.ts`, model: `tests/load/nat/nat-model.ts`. Pokretanje: `pnpm exec vitest run --project unit tests/load/nat`.

Metoda: pravi `createRateLimiter` s zadanim ograničenjima (`DEFAULT_RATE_LIMITS`), virtualni sat (`createFakeClock`), bez mreže. Adrese su samo dokumentacijski rasponi (192.0.2.10 učionica, 198.51.100.20 i 203.0.113.30 druge mreže). Očekivane brojke izračunate su ručno iz zadanih ograničenja, ne čitaju se natrag iz limitera. Scenariji slijede [ogranicenje-ip.md](ogranicenje-ip.md) §2; datoteka `Ductura_NAT_scenariji.json` nije bila dostupna oblaku, pa je to pretpostavka (vidi PR).

## Što pada (zadana ograničenja)

| Klasa (prag po adresi)         | Scenarij                                   | Ishod                                                     |
| ------------------------------ | ------------------------------------------ | --------------------------------------------------------- |
| `login` (30/min, 2 po prijavi) | 30 studenata istodobno                     | **15 ulazi, 15 dobiva 429** po adresi (`Retry-After` 2 s) |
| `login`                        | 300 studenata, svatko čeka `Retry-After`   | oko **19 min** do zadnjeg (1140 do 1160 s)                |
| `enroll` (300/min, 10/račun)   | 300 studenata u minuti                     | prolaze svi; 301. dobiva 429 po adresi                    |
| `enroll`                       | jedan student, 11 pokušaja                 | 11. dobiva 429 po računu; ostali nisu pogođeni            |
| `save` (1200/min)              | 300 studenata svakih 15 s                  | nitko ne dobiva 429                                       |
| `save`                         | 1000 studenata svakih 30 s, sinkrono       | 0, 200, 400, 400 odbijenih po naletu                      |
| `save`                         | 2000 studenata svakih 15 s, sinkrono       | 800, 1700, 1700 odbijenih po naletu                       |
| `default` (3000/min)           | 300 studenata × 5 zahtjeva na roku (1500)  | nitko ne dobiva 429                                       |
| `default`                      | 1000 studenata × 5 zahtjeva na roku (5000) | 3000 prolazi, **2000 dobiva 429** (`Retry-After` 1 s)     |

Ostalo što test pinira: druga adresa nije pogođena kad je adresa učionice prazna; kvota po računu nikad ne ugrožava studenta koji sprema svakih 15 s; cijeli tok razreda od 30 (prijava, upis, otvaranje, spremanje, predaja) prolazi bez 429 nakon što se prijava razvuče.

## Nalaz

- Prijava ruši i razred od 30: u najboljem redoslijedu ulazi 15, a kad svi prvo pošalju `login`, nijedna prijava se ne dovrši dok se ne dopuni bucket.
- Klasa `default` ovisi o obrascu zahtjeva: pri pokretanju nastave (20 zahtjeva po studentu) puca već kod **300** studenata; na roku (5 zahtjeva) tek oko 600+, a u testu s 1000 studenata 2000 zahtjeva dobiva 429.
- Spremanje (`save`) pada tek od oko 1000 studenata iza jedne adrese.
- Brojke se poklapaju s izračunom u ogranicenje-ip.md (§2.3 već navodi 300 studenata × 20 = 6000 naspram 3000).

## Granice mjerenja

- Vrijeme prijave (19 min) pretpostavlja da student koji čeka nastavlja od koraka koji je odbijen (najbolji slučaj); onaj koji krene ispočetka troši još žetona, pa je stvarno vrijeme prijave dulje.
- Ne mjeri se ponašanje klijenta (journal, „SYNCED”) na 429; to je u WEB repou.
- Svaki proces drži bucket u memoriji; ovdje je jedna instanca.
