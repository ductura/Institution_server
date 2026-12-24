# IP-1: istodobno pisanje na pravoj bazi

Mjerenje prije gradnje, 24. 12. 2026. Plan: [ISTODOBNO-PISANJE.md](https://github.com/ductura/.github/blob/main/docs/plan/reprodukcija-i-editor/ISTODOBNO-PISANJE.md), zadatak IP-1. Ništa u proizvodu ne uvozi ovaj kod. Osobe i tekst su izmišljeni.

## Zaključak

**Smjer A (poslužitelj određuje redoslijed) ide dalje, uz tri uvjeta.** Spajanje je točno. Današnje spremanje cijelog teksta pri svakoj promjeni, granica zapisa i brava po zadatku to ne podnose. Pričuva iz §5 plana zasad nije potrebna.

| Pitanje iz IP-1                    | Ishod                                                                                                                                                                                                           |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Isti tekst kod svih i točna obnova | **Da.** 10.002 sudara na shemi v4 i 10.002 na v5, 2, 4 i 6 pisaca: nijedna razlika                                                                                                                              |
| 95 posto promjena vidljivo do 2 s  | **Do četvero da, šestero ne.** Četvero uz slanje svake sekunde i čitanje svakih 0,5 s: 99,8 %. Šestero najviše 94,4 %. Uz čitanje svake sekunde: 88 do 94 % na 120 stranica. Na 300 stranica četvero ima 88,4 % |
| Broj odsječaka                     | **Ne prolazi današnju granicu.** Četvero koji neprekidno pišu potroše 10.000 odsječaka izvoza za oko 40 do 60 minuta                                                                                            |
| Veličina baze za sat pisanja       | **Previše.** 1,5 do 2,1 GiB uz četvero i šestero po timu na radu od 120 stranica; gotovo sve su cijele kopije teksta                                                                                            |

### Uvjeti

1. **IP-17 prije IP-8, ne poslije.** Ne čuvati cijeli tekst pri svakoj reviziji (dovoljni su zadnji i svaki n-ti, ostalo daje obnova) i podići granicu od 10.000 odsječaka u izvozu te 20.000 u lancu.
2. **IP-7 je nužan za više timova.** S 10 timova na istom zadatku tuđa se promjena vidi tek za 5,6 s (p95). Kad je brava zajednička, za 2,1 s. IP-7 je tu bravu uveo; mjerenje nakon izmjene je niže.
3. **Za šestero nije dovoljno češće ispitivanje.** Učestalije slanje stvara više odbijanja: 3,9 po spremljenom odsječku. Prag za šestero treba ponovno izmjeriti uz IP-10 (javljanje promjena) ili uz odgovor `stale_base` koji odmah nosi promjene koje nedostaju.

## Brojke

Svaki pisac tipka 6 znakova u sekundi bez ijedne stanke, 40 s; stvarno pisanje ima stanke, pa su brojke po satu gornji rub. Mreža je 40 ms po zahtjevu, potpis 20 ms ako ne piše drukčije.

| Pisaca | Stranica | Slanje / čitanje | Tuđe vidljivo p50 / p95 |     Do 2 s | Odbijeno po spremljenom | Odsječaka na sat | Baza na sat |
| -----: | -------: | ---------------- | ----------------------- | ---------: | ----------------------: | ---------------: | ----------: |
|      2 |      120 | 1 s / 1 s        | 1,27 / 2,17 s           |     87,9 % |                     1,0 |            5.642 |     0,8 GiB |
|      4 |      120 | 1 s / 1 s        | 1,28 / 2,05 s           |     93,6 % |                     1,0 |           11.057 |     1,5 GiB |
|      6 |      120 | 1 s / 1 s        | 1,32 / 2,17 s           |     90,0 % |                     2,0 |           14.948 |     2,0 GiB |
|      4 |      120 | 0,5 s / 0,5 s    | 0,83 / 1,35 s           |  **100 %** |                     2,0 |           15.428 |     2,1 GiB |
|      6 |      120 | 0,5 s / 0,5 s    | 1,12 / 2,04 s           |     94,4 % |                     3,9 |           13.709 |     1,9 GiB |
|      4 |      120 | 1 s / 0,5 s      | 1,07 / 1,71 s           | **99,8 %** |                     1,0 |           10.913 |     1,5 GiB |
|      6 |      120 | 1 s / 0,5 s      | 1,24 / 2,14 s           |     91,2 % |                     2,3 |           13.046 |     1,8 GiB |
|      4 |      120 | 2 s / 1 s        | 1,79 / 2,97 s           |     59,1 % |                     1,0 |            6.204 |     0,9 GiB |
|      4 |      300 | 1 s / 0,5 s      | 1,35 / 2,15 s           |     88,4 % |                     1,6 |            8.742 |     2,9 GiB |
|      4 |       10 | 1 s / 1 s        | 1,22 / 1,99 s           |     95,3 % |                     1,0 |           11.641 |     0,2 GiB |

Spor potpis (4 pisca, 120 stranica, 1 s / 1 s): uz 100 ms p95 je 2,18 s, uz 300 ms 2,82 s.

Šestero na 300 stranica uz 0,5 s nije mjerodavno (p95 6,2 s): pisci i poslužitelj dijele jedan proces, a on je bio potpuno zauzet.

**Timovi istog zadatka** (po 4 pisca, 10 stranica, 1 s / 1 s):

| Timova | Potpis | Brava prije IP-7 p95 | Zajednička brava p95 |
| -----: | -----: | -------------------: | -------------------: |
|      5 |  20 ms |               2,19 s |         nije mjereno |
|     10 |  20 ms |           **5,63 s** |               2,06 s |
|      5 | 100 ms |           **4,96 s** |               2,16 s |

**Nakon IP-7** (isti uvjeti, obje brave mjerene jedna za drugom na istom stroju, sporijem nego u tablici iznad; brojke se uspoređuju samo unutar retka):

| Timova | Potpis | Isključiva brava p95 | Dijeljena brava p95 | Do 2 s, isključiva / dijeljena |
| -----: | -----: | -------------------: | ------------------: | -----------------------------: |
|      5 |  20 ms |               2,90 s |              2,05 s |                61,8 % / 93,8 % |
|     10 |  20 ms |              10,47 s |       2,31 i 2,44 s |         10,7 % / 85,3 i 83,3 % |
|      5 | 100 ms |               5,62 s |              2,16 s |                19,4 % / 90,3 % |

S 10 timova p95 je i dalje iznad 2 s, malo više nego s jednim timom. Redak s 10 timova i dijeljenom bravom mjeren je dvaput, ostali jednom. Isključiva brava se za usporedbu uključuje s `--exclusive 1`.

**Čekanje na bravu nakon IP-7** (jedno mjerenje na lokalnom stroju; prag je 15 s bez ijednog isteka, a provjerava ga `tests/db/team-writing-race.pg.integration.test.ts`):

| Što čeka                          | Uz što                                       |       Medijan | Najdulje |
| --------------------------------- | -------------------------------------------- | ------------: | -------: |
| Uklanjanje člana                  | pet istodobnih slanja istog tima, potpis 1 s | jedan zahtjev |   1,05 s |
| Uklanjanje člana                  | slanje istog tima zadržano 1 s               | jedan zahtjev |   1,23 s |
| 20 slanja drugih timova           | u redu iza tog uklanjanja                    |        1,56 s |   1,69 s |
| 30 ulazaka u timove               | 5 timova piše bez stanke, potpis 100 ms      |        0,35 s |   0,55 s |
| 30 otvaranja postojećeg dokumenta | 5 timova piše bez stanke, potpis 100 ms      |        0,53 s |   0,89 s |

Slanja onih pet timova za to su vrijeme trajala najviše 0,63 s uz ulaske i 0,97 s uz otvaranja. Uklanjanje uz pet istodobnih slanja čeka oko jednog potpisa: jedno slanje se zapiše, a ostala četiri dobiju novo stanje bez novog potpisa.

U pregledniku rad od 120 stranica nije usko grlo: složiti i potpisati otisak odsječka traje 14 do 15 ms (p50), premještanje svojih promjena oko 3 ms (p95).

## Plan napada

Što može poći po zlu, koji je test potreban i što je već provjereno.

| Napad ili kvar                                        | Traženi ishod                                                                                                            | Stanje                                                                                                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dvostruki tekst: odgovor se izgubi, uređaj šalje opet | Isti bajtovi daju `duplicate` s istom revizijom, i kad su drugi u međuvremenu pisali; svako slovo je u radu točno jednom | Provjereno ovdje (`--lose`): 32 izgubljenih odgovora, broj znakova točan. Pravilo za IP-4: novi se odsječak slaže tek kad je jasno da stari nije primljen |
| Uklonjen član i dalje šalje                           | Odbijeno pod bravom, neposlani tekst ostaje na uređaju                                                                   | Baza: pgTAP `348`. Istodobno uklanjanje i slanje: `tests/db/team-writing-race.pg.integration.test.ts` (IP-7)                                              |
| Lažan autor u zahtjevu                                | Autor dolazi samo iz sesije                                                                                              | Baza: pgTAP `348`. IP-6 mora autora čitati iz `segment_author`, nikad iz odsječka                                                                         |
| Pomaknut sat uređaja                                  | Minuta ne može biti u budućnosti; redoslijed određuje samo poslužitelj                                                   | Poslužitelj odbija više od 2 min unaprijed. IP-4: premještanje čuva izvornu minutu, a tuđa minuta ne utječe na moju                                       |
| Prekid usred slanja                                   | Ništa izgubljeno ni udvostručeno nakon ponovnog otvaranja                                                                | Nije provjereno; IP-5, zatvaranje u svakoj točki                                                                                                          |
| Predaja dok drugi pišu                                | Predana je točno prikazana revizija; kasna promjena nije ni predana ni izgubljena                                        | Nije provjereno; IP-16                                                                                                                                    |
| Član šalje bez prestanka i drugi ne dolaze na red     | Svatko sprema u konačnom vremenu                                                                                         | Nema pravednog reda: uz 6 pisaca prosječno 3,9 odbijanja. IP-8 treba gornju granicu i test                                                                |

## Što se gubi pri spajanju

Editori se uvijek slože i obnova je točna, ali tekst ipak može nestati. Testovi su u webu, `packages/editor-core/src/editor/collab-trial.test.ts`. Brojke su za 10.000 sudara po shemi od početka `COLLAB_SEED=1`, jednake na v4 i v5:

- još nespremljen tekst, upisan u odlomak koji je drugi upravo obrisao: 31.885 znakova (`lostChars`). Rješava IP-8;
- **već spremljen tekst koji odnese tuđe brisanje**, i kad je obrisan samo dio odlomka: B upiše i spremi tekst unutar raspona koji je A u međuvremenu obrisao, a A-ovo se brisanje premjesti i obriše i B-ov tekst. To je 28.514 znakova (`sweptChars`), gotovo jednako kao u prvom slučaju. B-u tada ništa ne čeka na slanje, pa spašavanje samo neposlanih promjena to ne bi vidjelo. Tekst ostaje u lancu, ali ga u radu nema. Rješava IP-8, uz uvjet: spašava i spremljen tekst, a autor vidi što je nestalo i može to vratiti;
- jedan od dva istodobno dodana izvora i jedna od dvije istodobno promijenjene ćelije (IP-9);
- Enter na početku odlomka kojem drugi mijenja vrstu: gubi se samo novi prazan red (IP-3). To je uzrok u svim pregledanim uzorcima promjena koje se nisu mogle zapisati. Takvih je bilo 238; svaki pojedini nije pregledan.

U nasumičnim sudarima promjena bez učinka i promjena koja se ne može zapisati više ne ruše zapis. Prva se preskače, a druga se povlači s lista pisca.

## Ponavljanje

```sh
pnpm db:up:native
COLLAB_ADMIN_URL=postgres://ductus:<lozinka>@127.0.0.1:5432/ductura \
  node tests/db/concurrent-writing.ts --writers 4 --pages 120 --send 500 --poll 500
```

Skripta radi samo na bazi ovog računala, u vlastitoj kopiji koju na kraju briše. Na kraju provjerava da svi imaju isti dokument, da se slaže s lancem i da je svako slovo u radu točno jednom; inače stane s greškom.

## Granice mjerenja

- Jedno računalo (4 jezgre, Intel Xeon 2,30 GHz, Node 24.24.0, PostgreSQL 16). Pisci i poslužitelj dijele jedan proces, a trajanje je 40 s. Brojke po satu su preračunate.
- Pozvan je pravi servis za spremanje s pravom bazom, provjerom koraka i potpisom. HTTP sloj, vanjska pohrana i pravi servis za potpis nisu; mreža i potpis su zadana čekanja. Staging nije mjeren.
- Svatko ovdje piše u svoj odlomak. Sudare u istom odlomku mjeri pokus u editoru, na izmišljenim kratkim radovima.
- Puta za dohvat tuđih promjena (IP-6) još nema: popis se čita iz baze kao član tima, a sadržaj iz memorije.
- Rad je otvoren na shemi v4, kao i svi novi radovi danas.
- Veličina tima do 6 je granica iz koda. Za usporedbu, kolegij „Upravljanje informatičkim projektima” (Fakultet informatike i digitalnih tehnologija u Rijeci, [izvedbeni plan 2023./2024.](https://www.inf.uniri.hr/images/nastava/izvedbeni/2023_2024/PDS/2/DINP_FIDIT_2023_2024_UIP.pdf), pregledano 24. 12. 2026.) traži timove od 5 studenata koji zajedno pišu seminar.
