# Pogon Institution_servera

Kostur pogonskog priručnika (plan M11.3, D-277 NQ03 i NQ06; SRV-1812). Opisuje što proces javlja o sebi, kako se pokreće i gasi i što smije biti u zapisu. Objava na Render i popis varijabli okoline su u [DEPLOY.md](DEPLOY.md); lokalni stog u [LOKALNO.md](LOKALNO.md). Migracije izdanja i put natrag su u §4 i §5 (M11.2). Odjeljci označeni „otvoreno” čekaju svoje korake plana (M11.7, M11.9).

## 1. Živost i spremnost

| Ruta                 | Prijava | Što znači                                                                                                                                                                                          |
| -------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/health` | ne      | Proces odgovara. Uvijek `200`, uz `state: ok` ili `degraded` za glavnu bazu i verzije za predučitavač. Za health check platforme (Render, `HEALTHCHECK` u slici).                                  |
| `GET /api/v1/ready`  | ne      | Proces smije primati promet. `200` samo kad je glavna baza dostupna **i migracije su gotove**; inače `503` s `Retry-After: 5`, a za vrijeme gašenja `503` s `status: draining` i `Retry-After: 1`. |

Spremnost provjerava tri sposobnosti (`server/http/ready-capabilities.ts`), svaku s vlastitim rokom unutar ukupnih 3 s:

- `database` (obvezna): glavna baza odgovara i migracije su gotove. Bez nje ruta vraća `503`.
- `storage`: port pohrane dokaza (`EVIDENCE_STORAGE_DOMAINS`). Bez konfiguracije `nije_konfigurirano`; domena koja nije provjerena `nedostupno`.
- `signing`: port potpisa (javni ključ). Bez KMS konfiguracije (`DUCTUS_KMS_*`) proces radi s potpisnikom koji uvijek odbija (`REFUSING_SIGNER`, `server/http/evidence-deps.ts`), pa je `nedostupno`; `nije_konfigurirano` je samo kad port javi `SIGNING_KEY_NOT_CONFIGURED`.

`storage` i `signing` se samo javljaju i ne vade repliku iz prometa; rute koje ih trebaju same vraćaju `503` (DAN-585). Odgovor nosi samo zatvorene riječi ugovora (`ok`, `nedostupno`, `nije_konfigurirano`), nikad poruku, adresu ni verziju.

### Kad su migracije „gotove”

Knjiga migracija `public.schema_migrations` pripada samo migratoru (D-91 mjera 6, pgTAP `db/main/tests/011-migration-ledger-access.sql`), pa je aplikacija ne čita. Spremnost čita samo katalog (`server/database/schema-readiness.ts`):

1. tablica knjige postoji, dakle migrator je barem jednom radio (inače kod `MIGRATIONS_MISSING`);
2. nijedna sesija ne drži savjetodavni lokot `scripts/db/migrate-locked.ts`, dakle migracija nije u tijeku (inače kod `MIGRATIONS_RUNNING`).

Poznata granica: prekinuto pokretanje migracija koje je otpustilo lokot ne razlikuje se od dovršenog. Usporedba s popisom migracija iz builda traži čitanje knjige, a to je vlasnikova odluka (otvoreno); prije objave je radi `pnpm release:migrate` (§4.1).

## 2. Provjera okoline pri pokretanju

`server/server.ts` provjerava okolinu prije nego što išta sluša. Za svaki problem ispiše jedan JSON redak na stderr i završi:

```json
{
  "time": "2026-11-21T08:00:00.000Z",
  "level": "error",
  "event": "startup.refused",
  "fields": { "problem": "APP_DATABASE_URL is not set" }
}
```

Redak imenuje varijablu, nikad njezinu vrijednost. Obvezna je samo `APP_DATABASE_URL`; ostale su neobvezne, ali postavljene moraju biti ispravne (`PORT`, `HOST`, `APP_ORIGIN`, `TRUSTED_PROXIES`, `DUCTURA_EDGE_IP_KEY`, `SHUTDOWN_GRACE_MS`, `METRICS_INTERVAL_MS`, `DUCTURA_MODE`, datoteka ustanova). Popis i značenje varijabli: [DEPLOY.md](DEPLOY.md), „Varijable okoline”.

Ograničenja broja zahtjeva čitaju se i iz postavki „Mreža i sigurnost”. Kad ih treba privremeno isključiti, postavi `DUCTURA_RATE_LIMIT_SETTINGS=off` i ponovno pokreni server: vrijede samo varijable `DUCTURA_RATE_LIMIT_*` i zadane vrijednosti. Zatim u konzoli ispravi postavku, ukloni varijablu i ponovno pokreni server. Dopušteno je samo `off`; druga vrijednost zaustavlja pokretanje. Pravila: [server/http/rate-limit/README.md](../server/http/rate-limit/README.md).

| Izlazni kod | Značenje                                                                                | Što napraviti                                                    |
| ----------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `0`         | uredno gašenje nakon SIGTERM ili SIGINT                                                 | ništa                                                            |
| `1`         | pokretanje nije uspjelo (`startup.failed`, npr. `EADDRINUSE`) ili gašenje je prešlo rok | pogledati kod u retku; zauzet port ili rok gašenja               |
| `78`        | okolina odbijena (`startup.refused`, EX_CONFIG iz `sysexits.h`)                         | ispraviti imenovanu varijablu; ponovno pokretanje samo ne pomaže |

## 3. Strukturirani zapis

Svaki redak procesa je jedan JSON objekt `{ time, level, event, fields }` iz `server/log/logger.ts`; `warn` i `error` idu na stderr, ostalo na stdout. Prije ispisa svaki dio prolazi kroz `redact` (`server/log/redact.ts`).

- **Nikad u zapisu:** e-pošta, ime i prezime, tekst rada, sadržaj dokumenta, kolačići, tokeni, lozinke, connection stringovi, potpisani URL-ovi. `redact` ih zamjenjuje s `[redacted]`; testovi `server/log/canary.test.ts`, `server/http/startup-log.test.ts` i `server/http/ready-capabilities.test.ts` to provjeravaju izmišljenim vrijednostima.
- **Događaji pokretanja:** `startup.refused`, `startup.failed`, `server.listening` (adresa i port na koji je proces sjeo).
- **Spremnost:** `ready.changed` jednom po promjeni ishoda, s `ready` i kodovima palih sposobnosti (npr. `MIGRATIONS_RUNNING`, `ECONNREFUSED`, `STORAGE_DOMAIN`). Ustaljeno stanje ne piše ništa, pa provjera svake sekunde ne puni zapis.
- **Baza zapisa:** zapisi iz kataloga događaja idu u `ductus_logs` kroz `server/log/writer.ts`; pri padu te baze ide samo rezervni redak s kodom.

## 4. Pokretanje, migracije i gašenje

1. Migracije se pokreću prije novog procesa (lokalno `pnpm db:migrate`; na stagingu i produkciji `pnpm release:migrate` po postupku niže). Migracije se nikad ne primjenjuju na produkciju iz agenta.
2. Proces se pokreće i odmah odgovara na `/api/v1/health`; `/api/v1/ready` ostaje `503` dok migracije ne završe.
3. Prvi SIGTERM ili SIGINT: `/api/v1/ready` vraća `draining`, novi zahtjevi se ne primaju, započeti se dovršavaju u roku `SHUTDOWN_GRACE_MS` (zadano 8 s), zatim se zatvaraju baze i proces izlazi s `0`; što ostane nakon roka izlazi s `1`.

### 4.1 Migracije izdanja (POG-MIGRACIJE, M11.2)

Pravilo je Ductus `docs/backend/baza-i-pogon.md` §4.8 i D-91 t. 7: **produkcija ide samo naprijed**. `dbmate rollback` i `pnpm db:migrate:down` rade samo na lokalnom stogu (adresa `127.0.0.1:54329` je upisana u naredbu); nijedna skripta ih ne poziva protiv udaljene baze. Put natrag je kopija snimljena neposredno prije migracije ili forward-fix migracija (§5).

`pnpm release:migrate [--database main|logs|legal]` radi četiri koraka redom i za svaki ispisuje ishod (`[n/4] <korak>: ok|refused|failed (<kod>)`):

| Korak        | Što radi                                                                                                                                                                                                                                                                                                                                                                                  | Kad stane                                                                                                                                                                                                                                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. preflight | Popis migracija koje čekaju: datoteke iz `db/<baza>/migrations` provjerene prema `migrations.sum`, umanjene za verzije u `schema_migrations` (čita ih kao migrator, D-91 mjera 6).                                                                                                                                                                                                        | `release_running` (drugo izdanje iste baze drži lokot izdanja), `lock_unavailable`, `ledger_mismatch` (knjiga ne odgovara datotekama), `ledger_table_missing`, `applied_unknown` (baza ima verziju koju ovaj commit ne zna), `out_of_order`. Izlaz 2, ništa nije promijenjeno. Bez čekajućih: izlaz 0 bez kopije. |
| 2. backup    | Šifrirana kopija te baze kroz `server/backup` (POG-BACKUP, [pogon/backup.md](pogon/backup.md)) u `DUCTURA_BACKUP_DIR`. Verzija u kopiji mora biti ona koju je vidio preflight, a knjiga se neposredno prije migracije čita ponovno i mora biti ista. Rok čuvanja je `DUCTURA_BACKUP_RETENTION_DAYS` kao kod `backup:create`, jer izrada skupa briše skupove starije od roka u istoj mapi. | `dump_failed`, `backup_stale`, `ledger_changed` i ostali kodovi kopije. Izlaz 1, ništa nije migrirano.                                                                                                                                                                                                            |
| 3. migrate   | `scripts/db/migrate-locked.ts` (savjetodavni lokot, `dbmate up --strict`); ispis dbmatea prolazi kroz `  \|`.                                                                                                                                                                                                                                                                             | Izlaz 1, ispis koje su migracije u ovom pokretanju ušle i **naredba vraćanja kopije iz koraka 2**.                                                                                                                                                                                                                |
| 4. ready     | `GET /api/v1/ready` dok ne vrati `200` (poštuje `Retry-After`, rok `DUCTURA_RELEASE_READY_TIMEOUT_S`, zadano 120 s).                                                                                                                                                                                                                                                                      | Izlaz 1 i ista naredba vraćanja.                                                                                                                                                                                                                                                                                  |

Varijable (vrijednosti samo u okolini računala s kojeg se pokreće, nikad u repou):

| Varijabla                                                                                                   | Značenje                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DUCTURA_RELEASE_URL`                                                                                       | Adresa baze kao njezin vlasnik (član migratora, SET i INHERIT kao u [STAGING.md](STAGING.md) koraku 3); u upitu samo `sslmode`. Na Neonu **direktna** adresa; pooled (`-pooler`) se odbija ([DEPLOY.md](DEPLOY.md), „Baza na Neonu”) |
| `DUCTURA_RELEASE_READY_URL`                                                                                 | `https://<poslužitelj>/api/v1/ready`; druga putanja se odbija                                                                                                                                                                        |
| `DUCTURA_RELEASE_READY_TIMEOUT_S`                                                                           | Rok čekanja spremnosti u sekundama, 1 do 3600 (zadano 120)                                                                                                                                                                           |
| `DUCTURA_BACKUP_DIR`, `DUCTURA_BACKUP_AGE_RECIPIENT`, `DUCTURA_BACKUP_RETENTION_DAYS`, `DUCTURA_PG_BIN_DIR` | Kao kod `pnpm backup:create`                                                                                                                                                                                                         |

Cijelo izdanje, od preflighta do kraja, drži **lokot izdanja** (savjetodavni lokot na zasebnoj psql sesiji, drugi ključ od `migrate-locked.ts`, pa ga `/api/v1/ready` ne čita kao migraciju u tijeku); drugi `release:migrate` iste baze se odbija. SIGINT ili SIGTERM tijekom koraka 3 prosljeđuje se `migrate-locked.ts`, koji zaustavlja dbmate (transakcija migracije se poništava), a skripta čeka njegov kraj. Skripta ulogu migratora dodaje sama (`role=` samo za `migrate-locked.ts`), lozinku procesima daje samo kao `PGPASSWORD` i nikad ne ispisuje adresu ni lozinku. Izlazni kodovi: 0 migrirano i spremno (ili ništa ne čeka), 1 korak nije uspio, 2 odbijeno prije ikakve promjene.

Kad korak 3 ili 4 ne uspije, ispis završava ovako (put skupa je stvarni put kopije iz koraka 2):

```
Way back: restore this copy (owner only, into a new empty database; this script never runs it):
  DUCTURA_RESTORE_URL='<postgres:// URL of the new_empty_database, as its owner>' \
  DUCTURA_BACKUP_AGE_IDENTITY_FILE='<path of the age private key>' \
  DUCTURA_RESTORE_CONFIRM='<new_empty_database>' \
  pnpm backup:restore '/srv/kopije/ductura-backup-20261129T031500Z' main --remote
Or a forward-fix migration (docs/OPERATIONS.md §5).
```

Skripta tu naredbu **nikad ne pokreće**. Udaljeno vraćanje traži `--remote` i potvrdu jednaku imenu nove prazne baze (POG-BACKUP), a odluku i korak donosi vlasnik (§5).

### 4.2 Proba prije izdanja (lokalno)

`pnpm db:migration-drill <X>` na lokalnom klasteru (`127.0.0.1:54329`, ili `DUCTURA_DRILL_URL` na petlji) uvježbava put natrag za izdanje čije migracije dolaze iza verzije X:

1. nova baza `migration_drill_<sufiks>` migrira se do X uključivo. `dbmate up` nema ciljnu verziju, pa proba pokreće dbmate nad privremenom mapom s migracijama do X, a za HEAD nad `db/main/migrations/`;
2. puni se izmišljenim retcima (`scripts/operations/migration-drill/drill-seed.sql`; X najranije `20261101010000`) i bilježi se stanje: sažetak sheme iz kataloga (sheme, relacije s vlasnikom, pravima i RLS-om, stupci, ograničenja, indeksi, funkcije, politike, okidači, enumi, proširenja), broj redaka svake tablice i verzije;
3. kopija kroz POG-BACKUP (ključ šifriranja postoji samo u procesu probe);
4. migracija do HEAD; baza se mora razlikovati od stanja X;
5. kopija se vraća u novu praznu bazu, čija shema, broj redaka i verzije moraju biti jednaki stanju X.

Sve baze i privremene mape probe brišu se na kraju, i nakon neuspjeha. Udaljeni klaster se odbija (`target_not_local`, izlaz 2). Dva oblika koja `pg_dump`/`pg_restore` mijenjaju bez promjene značenja uspoređuju se u jednom obliku: pravo jednako vlasnikovom zadanom vraća se kao `NULL`, a izrazi CHECK i uvjeti okidača gube suvišne zagrade.

`scripts/operations/migration-drill/migration-drill.pg.integration.test.ts` (`pnpm test:integration:pg`, CI „Testovi migracija”) vrti probu nad dvije zadnje migracije i provjerava da HEAD koji ne prolazi daje `migrate_to_head_failed` bez zaostalih baza. Lokalno (PostgreSQL 16, 310 migracija): do X oko 2 s, kopija 0,3 s, HEAD 0,05 s, vraćanje oko 2 s.

### 4.3 Postupak izdanja

**Prije izdanja** (pisac i neovisni pregled u PR-u, Daniel prije objave):

1. Migracije izdanja su spojene u `main` s neovisnim pregledom i zelenim CI-jem (knjiga D-91, pgTAP, testovi migracija i proba iz §4.2).
2. Za svaku migraciju izdanja zna se odgovor na „što ako treba natrag”: je li dovoljna forward-fix migracija ili samo kopija (npr. migracija koja briše ili prepisuje podatke).
3. Lokalno `pnpm db:migration-drill <X>`, gdje je X zadnja verzija koja je već na ciljnoj bazi; ishod `ok: true` i izmjerena trajanja idu u zapis izdanja.
4. Provjeri da kopije rade (`pnpm backup:create` iz [pogon/backup.md](pogon/backup.md) je prošao zadnje noći) i da je privatni ključ `age` dostupan vlasniku.

**Tijekom izdanja** (samo Daniel, na stagingu pa na produkciji):

1. `git checkout` točno onog commita koji se objavljuje, `pnpm install`.
2. `pnpm release:migrate` (za svaku bazu koju izdanje mijenja: `--database main`, `logs`, `legal`), dok stari proces još radi.
3. Na `[4/4] ready: ok` objava procesa (**Manual Deploy** u Renderu, [STAGING.md](STAGING.md), [DEPLOY.md](DEPLOY.md)).
4. Na izlaz 2 ništa nije promijenjeno: ispravi uzrok (npr. ne onaj commit) i ponovi. Na izlaz 1 nakon kopije: §5.

**Nakon izdanja:**

1. `/api/v1/ready` novog procesa vraća `200`, a zapis nema `startup.refused` ni `ready.changed` s `MIGRATIONS_*`.
2. U zapis izdanja: commit, verzija prije i poslije, put skupa kopije iz koraka 2 i trajanja.
3. Skup kopije čuva se dok izdanje nije prihvaćeno; rok brisanja je onaj iz POG-BACKUP-a (zadano 30 dana).

## 5. Vraćanje ili forward-fix

Odluka se donosi kad korak 3 ili 4 ne uspije ili kad se nakon izdanja pokaže kvar koji dolazi od migracije.

| Stanje                                                                                          | Odluka                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migracija nije ušla (dbmate je poništio njezinu transakciju; ispis „applied in this run: none”) | Baza je u stanju prije izdanja. Ne objavljuj novi proces; popravak ide kao nova migracija kroz PR. Vraćanje nije potrebno.                                                                                                                           |
| Ušao je dio migracija, stari proces radi s novom shemom                                         | **Forward-fix**: nova migracija iza vrha kroz PR (D-91: postojeća migracija se ne mijenja ni ne briše), pa ponovno `pnpm release:migrate`.                                                                                                           |
| Migracija je oštetila ili izgubila podatke, ili forward-fix nije moguć u prihvatljivom roku     | **Vraćanje kopije** iz koraka 2 naredbom iz ispisa: u novu praznu bazu, s `--remote` i potvrdom. Zatim se proces usmjeri na vraćenu bazu (adresa u Renderu), a podaci upisani između kopije i vraćanja su izgubljeni i bilježe se u zapis incidenta. |

**Vraćanje kopije glavne baze na upravljanoj bazi (Neon, Render).** `backup:restore … main --remote` ondje kao vlasnik bez superusera staje s `restore_failed`: `ALTER … OWNER TO` traži pravo CREATE na shemi koje vlasničke uloge nemaju, a `--exit-on-error` tada poništi sve. Ništa se ne ošteti, ali baza se ne vrati. Lokalno, kao superuser, vraćanje radi. Dok se to ne popravi (zaseban zadatak), na Neonu je prvi put natrag **vraćanje grane na trenutak prije izdanja** u Neon konzoli: vraća sve baze te grane (`ductura` i `ductus_legal`), adresa ostaje ista, a stanje prije vraćanja Neon čuva kao zasebnu granu. Prije izdanja provjeri da razdoblje povijesti tvog plana pokriva trajanje izdanja.

Tko što radi:

- **Daniel (vlasnik):** jedini pokreće `release:migrate` na stagingu i produkciji, donosi odluku vraćanje ili forward-fix u stvarnom incidentu, drži pristupne podatke baza i privatni ključ `age`, pokreće vraćanje (`backup:restore --remote`) i mijenja adresu baze u Renderu.
- **Pisac (agent):** piše forward-fix migraciju kroz PR i pokreće samo lokalnu probu (`pnpm db:migration-drill`) i testove. Nikad ne pokreće migracije ni vraćanje protiv udaljene baze i nema pristupne podatke.
- **Neovisni pregled i CI:** prije spajanja migracije i forward-fixa (knjiga D-91, pgTAP, proba nad dvije zadnje migracije).

## 6. Otvoreno

- Pristup podrške sadržaju rada: put ne postoji i operater ne čita sadržaj (D-172). Postupak (dva pristanka, najdulje 72 h, trag koji vide student i administrator ustanove) je PRIJEDLOG u [ADR-u](adr/support-access.md) i gradi se tek nakon vlasnikove potvrde.
- Produkcijski Dockerfile, Caddy i stranica statusa: M11.7 (javni status `server/http/public-status.ts` čeka DAN-839-3); postupak incidenta također M11.7.
- Stvarno pokretanje `release:migrate` na stagingu i produkciji nije izvršeno: Danielov korak. Skripta je provjerena testovima i lokalnim pokretanjem nad lokalnom bazom.
- Usporedba knjige s popisom migracija iz builda u `/api/v1/ready` (§1, „Poznata granica”) ostaje vlasnikova odluka; `release:migrate` tu usporedbu radi izvan procesa, s pravima migratora.
- Nadzor i uzbune iz vlastitih provjera (spremnost, worker, rok predaje): M11.9.
- Uz `database`, `storage` i `signing` ugovor spremnosti poznaje i `queue` (worker); sonda dolazi s workerom.
