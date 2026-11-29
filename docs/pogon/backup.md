# Sigurnosna kopija baza i vraćanje

Dnevna šifrirana logička kopija svih baza servera i postupak vraćanja (POG-BACKUP; DAN-1016, DAN-889 dio 1, DAN-1021; kontekst DAN-1012). Pravilo je Ductus `docs/backend/baza-i-pogon.md` §4.7: uz PITR upravljane baze postoji dnevni `pg_dump`, šifriran alatom `age`, u spremniku drugog dobavljača. Kopija postoji tek kad je vraćanje dokazano.

## Što se kopira

Svaka baza iz `scripts/db/databases.ts`, istim redom kao `pnpm db:migrate`:

| Ime     | Baza           | Lokalno (stog i CI) |
| ------- | -------------- | ------------------- |
| `main`  | `ductura`      | `127.0.0.1:54329`   |
| `logs`  | `ductus_logs`  | `127.0.0.1:54330`   |
| `legal` | `ductus_legal` | `127.0.0.1:54329`   |

Kopija je `pg_dump --format=custom` jedne baze. Ne sadrži uloge klastera ni prava na samu bazu (`CONNECT`), pa se prije vraćanja u novi klaster uloge postavljaju kao kod migracija (`db/*/local/migrator.sql` i datoteke prijava). Odsječci u bucketu nisu u kopiji baze; kopija bucketa (DAN-1017) je zaseban zadatak.

## Izrada kopije

```
DUCTURA_BACKUP_DIR=/srv/kopije \
DUCTURA_BACKUP_AGE_RECIPIENT=age1… \
DUCTURA_BACKUP_URL_MAIN=postgres://…/ductura \
DUCTURA_BACKUP_URL_LOGS=postgres://…/ductus_logs \
DUCTURA_BACKUP_URL_LEGAL=postgres://…/ductus_legal \
pnpm backup:create
```

| Varijabla                       | Značenje                                                                          |
| ------------------------------- | --------------------------------------------------------------------------------- |
| `DUCTURA_BACKUP_DIR`            | Mapa u kojoj nastaju skupovi kopija (obavezno)                                    |
| `DUCTURA_BACKUP_AGE_RECIPIENT`  | Javni ključ `age` (`age1…`, obavezno); privatni ključ nikad nije na serveru       |
| `DUCTURA_BACKUP_URL_<IME>`      | Adresa svake baze (`MAIN`, `LOGS`, `LEGAL`, obavezno)                             |
| `DUCTURA_BACKUP_RETENTION_DAYS` | Rok čuvanja u danima, 1 do 3650 (zadano 30)                                       |
| `DUCTURA_PG_BIN_DIR`            | Mapa s `pg_dump` i `psql` iste ili novije verzije od poslužitelja (zadano `PATH`) |

Svaka pokrenuta sesija dobiva mapu `ductura-backup-GGGGMMDDTHHMMSSZ` (UTC) s datotekama `<ime>.dump.age` i `manifest.json`. Mape i datoteke su samo za vlasnika (0700 i 0600).

- **Bez šifriranja nema kopije.** Bez primatelja, ili s primateljem koji nije oblika `age1…`, naredba odbija rad s izlaznim kodom 2 prije nego što išta pokrene ili napiše. Izlaz `pg_dump` ide izravno u `age`, pa nešifrirana kopija nikad ne nastaje na disku.
- **Manifest** za svaku bazu bilježi SHA-256 i veličinu šifrirane datoteke, zadnju dbmate verziju (`max(version)` iz `schema_migrations`), izmjereno trajanje, a za cijeli skup vrijeme izrade i vrstu šifriranja.
- **Rok čuvanja.** Tek kad je novi skup potpun (sve baze i manifest), brišu se skupovi stariji od roka. Briše se samo mapa točno tog oblika imena, nikad druga datoteka. Neuspjela noć ne briše ništa staro, a nedovršeni novi skup briše se cijeli.
- **Lozinka** iz adrese baze (i iz `?password=`, dekodirana kao u libpq, pa `+` ostaje `+`) ide procesu samo kao `PGPASSWORD`, nikad u argumentima naredbe. Procesi dobivaju samo `PATH` i te varijable, pa nijedna `PG*` varijabla okoline ne može usmjeriti alat na drugi poslužitelj.
- **Ispis** je JSON s imenima, veličinama, hashevima i trajanjima, bez adresa i lozinki. Izlazni kodovi: 0 uspjeh, 1 kopija nije uspjela (skup je obrisan), 2 neupotrebljiva postavka (ništa nije pokrenuto).

## Vraćanje

```
DUCTURA_RESTORE_URL=postgres://ductus:…@127.0.0.1:54329/vracena_ductura \
DUCTURA_BACKUP_AGE_IDENTITY_FILE=/sigurno/mjesto/backup-key.txt \
pnpm backup:restore /srv/kopije/ductura-backup-20261129T031500Z main
```

Ciljna baza mora postojati i biti prazna (`CREATE DATABASE …`), a uloge koje kopija spominje moraju postojati u klasteru. Redoslijed provjera je stalan:

1. **Meta.** Zadano se vraća samo u lokalnu bazu: `localhost`, `127.0.0.1`, `[::1]`, `*.invalid`, `*.test`, `*.localhost`, isto pravilo kao `target_not_local` u `scripts/operations/restore-drill/`. Parametri `host`, `hostaddr` i `service` u adresi čine metu udaljenom. Inače: `target_not_local`, izlaz 2. Adresa sa znakom `#` ili s parametrom `dbname` odbija se (`target_invalid`, izlaz 2), jer bi libpq iz njih pročitao drugi poslužitelj ili bazu.
2. **Manifest** se čita polje po polje; ime datoteke mora biti `<ime>.dump.age`, pa put izvan skupa nije moguć (`manifest_invalid`). Vrsta šifriranja mora odgovarati (`encryption_mismatch`).
3. **SHA-256 i veličina** šifrirane datoteke moraju odgovarati manifestu, inače `checksum_mismatch`, izlaz 1, i ništa se ne pokreće.
4. **Dešifriranje** (`age --decrypt --identity …`) ide izravno u `pg_restore --single-transaction --exit-on-error`. Svaka greška poništava cijelo vraćanje.

Ispis je JSON s imenom, dbmate verzijom i trajanjem. Izlazni kodovi: 0 vraćeno, 1 provjera ili vraćanje nije uspjelo, 2 neupotrebljiva postavka ili odbijena meta.

### Udaljena meta (samo vlasnik, po ovom postupku)

Vraćanje u udaljenu bazu (staging ili, u nuždi, produkcija) radi samo Daniel. Agent to nikad ne radi.

1. Na upravljanoj bazi napravi novu praznu bazu; postojeću bazu nikad ne prepisuj.
2. Pokreni naredbu sa zastavicom `--remote` i potvrdom jednakom imenu ciljne baze, npr. `DUCTURA_RESTORE_CONFIRM=vracena_ductura`. Bez zastavice: `target_not_local`; bez potvrde ili s drugim imenom: `remote_not_confirmed`. Oboje izlaz 2, ništa nije pokrenuto.
3. Nakon vraćanja provjeri dbmate verziju iz ispisa prema `db/<ime>/migrations` i pokreni `pnpm db:migrate:<ime>` ako je kopija starija od koda.
4. Zapiši izmjereno trajanje i rezultat u zapis probe (RTO, §4.7).

## Dokaz vraćanja

`tests/db/backup-restore.integration.test.ts` (`pnpm test:database`, CI „Testovi migracija”) klonira svaku od triju baza lokalnog stoga (`CREATE DATABASE … TEMPLATE`), radi kopiju klonova stvarnim `pg_dump`, vraća svaku stvarnim `pg_restore` u svježu bazu i uspoređuje broj redaka i kontrolni zbroj (`md5` uređenih redaka) svake tablice. Drugi testovi u stogu ostavljaju retke koji krše provjereni strani ključ (upisane uz `session_replication_role = replica`). Vjerna kopija takve baze ne može se vratiti, i to je ispravno, pa test te retke briše samo iz klona i ispisuje njihov broj. Sam stog test ne dira. Izmjerena trajanja ispisuje kao JSON redak `measured: backup-restore`. Provjerava i da se udaljena meta bez potvrde odbija prije pokretanja ijednog procesa. CI nema `age`, pa test koristi ubačeni testni šifrator (AES-256-CTR sa slučajnim ključem); adapter `age` pokriva `server/backup/age-encryptor.test.ts` s lažnim pokretačem procesa, a PR prilaže lokalni prolaz sa stvarnim `age`.

## Što je vlasnikovo

- Par ključeva `age` (`age-keygen`) i čuvanje privatnog ključa izvan servera i izvan repoa.
- Odredište kopija kod drugog dobavljača i prijenos mape kopija onamo.
- Pokretanje svaku noć (cron ili Render job) i prvo stvarno pokretanje na stagingu. Raspoređivač `server/backup/scheduler.ts` se zasad ne spaja (V-6).
- Rok čuvanja: zadano 30 dana. Brisanje po roku (§4.7) potpuno je tek kad istekne i rok kopije, pa izbrisani podaci ostaju u kopijama najviše toliko dana.

## Otvoreno

- Vraćanje ponovno provjerava svaki strani ključ. Baza s retcima koji ga krše (moguće samo uz isključene okidače) ne može se vratiti: `restore_failed`, a cijela transakcija se poništava. Proba vraćanja zato otkriva i takvu štetu.

- §4.7 traži `age`, a DAN-1016 spominje ključ iz `server/external/keys`, gdje su samo potpisnici. Do Danielove odluke šifrira se s `age`.
- Kopija bucketa (DAN-1017) i mjesečna proba s `ductus verify` (R-8, M10.Z2) nisu dio ovog postupka.
