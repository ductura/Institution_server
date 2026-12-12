# Plan rada v1

Zadatak: F4-PM2-R15-SRV `f4-pm2-r15-srv` (Ductus#2059, nalog c.7199153557; redak PM2-R15 pregleda funkcija prije F4, korak M5.14b plana). Status: **aditivno, unatrag kompatibilno** (API 1.162.0). Baza je `20261220380000_work_plan.sql` (tablica `collaboration.work_plan`, RPC `get_work_plan`, `put_work_plan`, `delete_work_plans`); rute su montirane iz `server/http/work-plan/` (`createWorkPlanRoutesFor(databases.main)`). Lažni dev server ih odgovara izmišljenim podacima.

## Načela

- **Plan nije promjena dokumenta** (D-234 točka 1): nije u evidenciji, prikazu uživo (D-142) ni reprodukciji (D-143) i ne piše dokument, reviziju, segment, potvrdu ni sažetak.
- **Vidi ga samo student vlasnik rada** (D-234 točka 2; C-23, iz odnosa, ne iz uloge). Mentor, nastavnici rada i administrator dobivaju isti 404 kao za tuđi, nepoznati i neispravan rad.
- **Piše se cijeli.** Uređaj šalje pitanje, sve svrhe i sve pojmove; izmjena, uklanjanje i pražnjenje su jedan poziv. Plan bez pitanja, svrha i pojmova se ne čuva. Uređiv je i tijekom dorade (D-234 točka 6); ništa se ne čuva po rundi.
- **Poglavlje je id bloka naslova** (kao `nodeId` sidra), nikad tekst rada. Poslužitelj plan ne uspoređuje s dokumentom: svrhu poglavlja kojeg više nema briše klijent pri sljedećem upisu.
- **Briše se s radom** (D-130): sweep `collaboration.purge_orphan_work_data` uklanja plan rada kojeg više nema (uz pravne zadrške kao ostalo).
- Samo izmišljeni podaci u vektorima, fixtureima i primjerima.

## Rute

Obje na `/api/v1/works/{documentId}/plan`, pristup `student_owner`. Svaka ima 401 `unauthorized`, 404 `not_found` i 503 `unavailable`; `PUT` još `MUTATION_GUARD`, 415, 400 `invalid_json` i 422 `invalid_input`. Nova klasa pristupa se ne uvodi, nema novih kodova grešaka.

| ID rute         | Metoda i put | Opis                                        |
| --------------- | ------------ | ------------------------------------------- |
| `work.plan.get` | `GET …`      | plan koji vlasnik čuva (prazan ako ga nema) |
| `work.plan.put` | `PUT …`      | zatvoreno: 410 nakon 401 i 404 (niže)       |

Oblik plana: `{question, purposes, terms, updatedAt}`.

- `question`: `null` ili jedan redak od 1 do 300 znakova.
- `purposes`: do 200 `{nodeId, purpose}`; `nodeId` UUID bloka (jednom), `purpose` jedan redak od 1 do 300.
- `terms`: do 200 `{term, definition, kind, aliases?}`; `term` redak od 1 do 80 (jednom, velika i mala slova su isto), `definition` redak od 1 do 500, `kind` `term` ili `abbreviation` (D-250 točka 8: kratice su u Pojmovniku).
- Redak je NFC, bez kontrolnih znakova i bidi kontrole, bez razmaka na rubovima (inače 422). Duplikat bloka ili pojma, više od 200 stavki i nepoznato polje su 422 (`aliases` je od API-ja 1.245.0 poznato polje pojma, odjeljak „Drugi nazivi pojma”).
- `updatedAt` je `null` dok plan ne postoji. `GET` bez plana: `{question: null, purposes: [], terms: [], updatedAt: null}`.
- Tijelo `PUT` do 1 MiB (gornja granica koju shema dopušta u UTF-8).

## Rokovi poglavlja (SRV-ED-ROKOVI)

Zadatak SRV-ED-ROKOVI `srv-ed-rokovi` (Ductus#2063; ED-CIJELI B103, uz B20 i C-16). Status: **aditivno, unatrag kompatibilno** (API 1.230.0). Baza je `20261221550000_rok_poglavlja.sql`.

- Rok poglavlja je **studentov vlastiti rok** („Vaš rok za {poglavlje}”, „postavili ste sami” u prototipu): jedan kalendarski dan po poglavlju, poglavlje je id bloka naslova kao kod svrhe. Čuva se uz plan (stupac `collaboration.work_plan.dues`), pa vrijede ista načela: samo student vlasnik, nije promjena dokumenta, briše se s radom.
- Nose ga samo `work.plan.state.get` i `work.plan.state.put`, kao neobavezno polje `dues`: do 200 `{nodeId, dueOn}`, `nodeId` jednom (velika i mala slova su isto), `dueOn` dan koji postoji, `YYYY-MM-DD` od 2000-01-01 do 2099-12-31 (inače 422).
- Čitanje uvijek vraća `dues` (prazna lista kad rokova nema).
- Upis bez `dues` zadržava spremljene rokove (stariji uređaj ih ne briše); `dues: []` ih uklanja. Plan bez pitanja, svrha, pojmova i rokova se prazni; sam rok čuva plan.
- `work.plan.get` i `work.plan.put` ostaju kakvi su bili: rokove ne prikazuju i ne brišu.
- RPC: `collaboration.get_work_plan_state`, `collaboration.put_work_plan_dues_v` (`SECURITY DEFINER`, samo `ductus_app`); pgTAP `db/main/tests/262-work-plan-dues.sql` i retci u matrici pristupa.
- Rok dorade ostaje u `work.revision-due.get`, rok predaje u `dueAt` zadatka. Rokovi fakulteta nisu dio ovog ugovora: pravila fakulteta (`institution.faculty-rules.*`) nemaju polje za rok, pa bi to bila promjena sheme pravila i rute administratora (zaseban zadatak).

## Drugi nazivi pojma (ED-D-POJMOVNIK-SRV)

Zadatak ED-D-POJMOVNIK-SRV (Ductus#2064). Status: **aditivno, unatrag kompatibilno** (API 1.245.0). Baza je `20261221690000_plan_term_aliases.sql` (samo blaža `collaboration.is_plan_terms`; nema nove tablice, prava ni RPC-a).

- Pojam smije imati neobavezno polje `aliases`: najviše 10 redaka od 1 do 80 znakova, s istim pravilima kao `term` (NFC, bez kontrolnih znakova i bidi kontrole, bez razmaka na rubovima).
- U cijelom pojmovniku svaki pojam i svaki drugi naziv postoji samo jednom, bez obzira na velika i mala slova. Drugi naziv jednak svom pojmu, drugom pojmu ili drugom nazivu je 422.
- `aliases: []` sprema se kao da polja nema. Pojam bez drugih naziva čita se bez polja, pa su odgovori bez drugih naziva bajt po bajt kao prije.
- Vrijedi na sve četiri rute plana (`work.plan.get`, `work.plan.put`, `work.plan.state.get`, `work.plan.state.put`).
- **Upis zamjenjuje pojmovnik zajedno s drugim nazivima.** Za razliku od rokova, upis pojma bez `aliases` uklanja njegove spremljene druge nazive, pa stariji uređaj koji polje ne poznaje svakim upisom pojmovnika briše nazive koje je upisao noviji. To je prihvaćeno ponašanje: plan se piše cijeli (načelo „Piše se cijeli”), pojmovnik piše samo web, koji polje dobiva istodobno s ovim ugovorom, a dva uređaja na istom planu već su „zadnji upis vrijedi”. Spajanje po pojmu bi tražilo da poslužitelj uspoređuje pojmove starog i novog upisa, što ugovor svjesno ne radi.
- pgTAP `db/main/tests/321-plan-term-aliases.sql`; `work-plan.pg.integration.test.ts`; lažni dev-server ima iste slučajeve.

## Zatvaranje starog upisa (SRV-PLAN-V1-ZATVORI)

Zadatak SRV-PLAN-V1-ZATVORI `srv-plan-v1-zatvori` (DAN-622; Danielova odluka 1. 12. 2026. o verzioniranom prijelazu, otpuštena 12. 12. 2026. uz dokaz da nijedan podržani klijent više ne piše kroz v1). Status: **v1 dokument nepromijenjen pod rutom**, nova zajednička greška (API 1.318.0). Baza je `20261223260000_close_work_plan_v1_write.sql`.

- `work.plan.put` je zatvoren. Ruta ostaje u `openapi/v1.json` kakva je bila (stariji klijent ne dobiva drugi dokument), ali odgovara redom: 401 `unauthorized` bez žive sesije, 404 `not_found` za id koji nije id rada te za tuđi, nepoznati ili tuđe ustanove rad (odnos čita baza, kao `work.plan.get`), tek onda **410 `route_retired`** (`errors.routeRetired`). Tijelo se ne čita, ništa se ne piše, veza se zatvara. Zaštita mutacije (403) je i dalje prije svega.
- `route_retired` je zajednička greška (`SHARED_ERRORS`, `routes/error-catalog.json`): odgovor v1 rute koju je zamijenio verzionirani nasljednik. Objavljena je u `info.description`, kao 500, 429 i `session_idle_expired`, jer guard nekompatibilnih promjena ne dopušta novi status pod postojećom rutom. Vektor `route-retired` lažnog poslužitelja to pokazuje.
- `ductus_app` više nema EXECUTE nad `collaboration.put_work_plan(text, text, jsonb, jsonb)`; funkcija ostaje, ništa drugo se ne mijenja. pgTAP `db/main/tests/261-work-plan.sql` provjerava da je poziv odbijen (42501) i da ne mijenja plan ni verziju.
- Čitanje (`work.plan.get`, `work.plan.state.get`) i uvjetni upis (`work.plan.state.put`) ostaju isti.

## Što ugovor ne odlučuje

- podcrtavanje pojmova u tekstu (D-250 točka 5) i prikaze Nit i Pojmovnik: web (M5.14c);
- vidljivost mentoru (D-234 točka 2: u valu 1 ne vidi); proširenje je promjena prava i odluka vlasnika;
- usklađivanje svrha s blokovima dokumenta, snimke plana po rundi dorade i istodobno uređivanje s dva uređaja (zadnji upis vrijedi).
