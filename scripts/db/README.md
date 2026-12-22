# scripts/db

Alati za migracije i lokalni stog glavne baze (D-91). Prijenos iz Ductusa na `d52a92c3a108f3f0ec9c3639188a2ea669bba582` (S-0.13, DAN-726; S-0.14, DAN-727): ista logika i isti testovi, promijenjene su samo putanje (`db/main/local`, `db/main/migrations`, `db/main/tests`), ime compose servisa (`postgres-main`) i tipovi.

- `migrations-ledger.ts`: knjiga `db/main/migrations.sum` sa SHA-256 svake migracije u `db/main/migrations/`. Bez argumenata provjerava knjigu, s `--base <sha>` i da nijedna migracija tog commita nije promijenjena ni uklonjena (migracije se samo dodaju), a s `--write` ponovno piše knjigu (`pnpm db:sum`). CI je pokreće u koraku „Knjiga migracija (D-91)”. Dvije migracije iste baze s istom 14-znamenkastom verzijom padaju u svakom načinu rada, uključujući `--write` (tada se knjiga ne piše), jer dbmate drugu tiho preskače; poruka imenuje obje datoteke. Ductus: `scripts/engineering/migrations-ledger.mjs`.
  S `--base` provjerava i redoslijed (SRV-MIGRACIJE-BROJEVI): svaka migracija dodana u odnosu na bazu mora imati verziju strogo veću od najveće verzije baze, posebno za svaku bazu podataka. Poruka imenuje datoteku i najveću verziju baze i upućuje na `pnpm db:renumber`. Sama povijest baze se ne sudi, samo dodane migracije; na pushu u bazu CI uspoređuje s prethodnim vrhom grane.
- `functions-ledger.ts`: knjiga `db/main/functions.sum`, jedan redak po funkciji glavne baze (potpis, SHA-256 od `pg_get_functiondef`, vlasnik i prava izvršavanja). Bez argumenata uspoređuje knjigu s bazom u kojoj su sve migracije, a s `--write` je ponovno piše (`pnpm db:functions`). CI je pokreće u koraku „Knjiga funkcija (db/main/functions.sum)”. Uputa je niže, u odjeljku „Knjiga funkcija”.
- `squawk-migrations.ts` (SRV-SQUAWK-CI, iz Ductusa `scripts/engineering/squawk-migrations.mjs`, DAN-319): Squawk 2.70.0 linta samo `-- migrate:up` dio svake migracije svih baza (`databases.ts`) koja je nova ili promijenjena u odnosu na `--base <sha>`. Datoteka je jedina konfiguracija: verzija i SHA-256 binarnog za `linux-x64` (CI) i `win32-x64` (lokalna kuka), `--pg-version` iz `scripts/ci/postgres.ts`, pravila isključena za sve (`EXCLUDED_RULES`) i pravila koja se smiju priznati za jednu naredbu redom `-- squawk-ignore <pravilo>` (`INLINE_RULES`), svako s razlogom. Prije svakog pokretanja provjerava SHA-256 binarnog, a dva primjera (`squawk-fixtures/good.sql`, `bad.sql`) dokazuju da binarni prolazi dobru i odbija lošu migraciju. CI je pokreće u koraku „Squawk lint novih migracija”.
- `new-migration.ts` (`pnpm db:new <ime> [--db main|logs|legal]`): nova migracija s verzijom iznad najveće u lokalnoj mapi, na `origin/migracija/kopija-ductus-backend` i u otvorenim PR-ovima prema toj grani (`gh pr list`, `gh pr diff --name-only`), zaokruženo na korak 10000. Bez `gh` samo upozori; CI provjera redoslijeda i dalje vrijedi. Datoteka počinje s `-- migrate:up` i ima `-- migrate:down`, a knjiga se odmah ponovno piše.
- `renumber-migrations.ts` (`pnpm db:renumber [--base <ref>]`): migracije ove grane koje nisu iznad najveće verzije baze premješta (`git mv`) na sljedeće slobodne verzije iznad baze i otvorenih PR-ova, istim redom i s istim imenom; kasnija dodana migracija koja bi inače stala ispred premještene ide s njima. Zatim zamjenjuje stara imena i verzije u datotekama repoa, ponovno piše knjige i ispisuje što je promijenio. Migraciju koja postoji u bazi nikad ne dira, ni njezin tekst; golu verziju koju još nosi neka migracija koja ostaje ne mijenja.
- `migrate-locked.ts`: pokreće `dbmate up --strict` nad `db/main/migrations` dok na vlastitoj vezi drži `pg_advisory_lock`; gubitak veze, otkucaj koji ne uspije ili zapne i signal prije pokretanja zaustavljaju ga s izlazom 1. Veza je u [server/database](../../server/database/README.md). Ductus: `scripts/db/migrate-locked.mjs`.
- `native-db.ts`: `pnpm db:up:native` i `pnpm test:db:native`, glavna baza bez Dockera na lokalnom PostgreSQL-u (samo loopback). Redom pokreće isto što i `pnpm db:migrate`: `db/main/local/migrator.sql`, `dbmate up --strict` kao `ductus_migrator`, zatim prijave `app-login.sql`, `worker-login.sql` i `auth-login.sql` na lokalnom socketu. Lozinka prijave `ductus` nije javna: dolazi iz `DUCTUS_NATIVE_PGPASSWORD` ili se jednom stvara u datoteci 0600. Ductus: `scripts/db/native-db.mjs`.
- `pgtap.ts`: `pnpm test:db:logs` i `pnpm test:db:legal` (S-1F-d, DAN-797), `pg_prove --recurse --ext .sql` nad `testsDir` baze iz `databases.ts`, spoj iz `PG*` varijabli. Ruši pokretanje bez ijedne test datoteke, kad `pg_prove` nije pokrenuo svaku datoteku, bez ijednog testa ili s datotekom preskočenom cijelom (`1..0`); sam `pg_prove` tada izlazi s 0.
- `matrix-coverage.ts`: statička polovica provjere potpunosti matrice pristupa (DAN-1564). Čita popis iz `db/<baza>/tests/002-matrix-coverage.sql` i za svaki redak provjerava da imenovana pgTAP datoteka postoji, imenuje tablicu i sadrži tvrdnju o pristupu. Baza nije potrebna; da svaka tablica ima redak provjerava sama pgTAP datoteka.
- `provision-worker.ts`, `provision-auth.ts`: prijave `ductus_worker_local` i `ductus_auth_local` u compose kontejneru `postgres-main`, s lozinkom iz `DUCTUS_WORKER_LOCAL_PASSWORD` i `DUCTUS_AUTH_LOCAL_PASSWORD` (najmanje 16 znakova; lozinka ide kao jedan argument, nikad kroz ljusku). Ductus: `scripts/db/provision-*.mjs`.
- `index.ts`: javno sučelje mape.

Docker put: `pnpm db:up` diže samo servis `postgres-main` iz `compose.yaml` i pokreće `pnpm db:migrate` (provizija, migracije kroz zaključani runner, prijave). Prije toga postavi `DUCTUS_WORKER_LOCAL_PASSWORD` i `DUCTUS_AUTH_LOCAL_PASSWORD`. Sve lozinke u repou su samo lokalne i tako označene (`*-local-only`).

Testovi: `migration-numbers.test.ts` (dodjela verzije s lažnim `gh`, `db:renumber` i `db:new` na privremenom git repou), `functions-ledger.test.ts` (usporedba, poruke i pravi `git merge` dviju grana na privremenom repou), `tests/db/functions-ledger.integration.test.ts` (čitanje iz prave baze), `migrations-ledger.test.ts` (uključuje provjeru da svježe izračunata knjiga bajt-za-bajt odgovara `db/main/migrations.sum`), `migrate-locked.test.ts` (lažni klijent i lažni dbmate, pravi dbmate samo za provjeru signala), `tests/db/migration-versions.test.ts` (nijedna verzija dvaput), `native-db.test.ts` i `provision-*.test.ts` (bez baze), `local-stack.test.ts` (skripte u `package.json` i `compose.yaml`) i `local-files.test.ts` (LF). Na pravom PostgreSQL-u (vitest projekt `database`, posao `database` u CI-ju): `tests/db/migrate-lock.integration.test.ts` (zaključavanje), 11 `tests/db/*-migration.integration.test.ts`, preneseni iz Ductusa `tests/integration` na `d52a92c3` s istim tvrdnjama, i `tests/db/local-roles.integration.test.ts` (uloge nakon `pnpm db:up:native` na vlastitom klasteru).

Dolazi kasnije: pgTAP (S-0.15).

## SRV-1409 / DAN-379 (M2.8)

Migracija [20261126100400_co_mentor_committee.sql](../../db/main/migrations/20261126100400_co_mentor_committee.sql) koristi postojeće vremenski ograničene dodjele po radu i radnji iz `institution.work_grant`. Mentor čita kroz mentorski odnos, a sumentor čita prije i poslije predaje kad mu je dodijeljena radnja `read_text`. Predaju rada upisuje student. Dodjela povjerenstvu na mentorstvu otvara pristup predanom dokumentu nakon upisa predaje.

Korisničko sučelje za sumentora i povjerenstvo dolazi u M6.12 nakon odluke U-1 o prikazu sadržaja. Lokalni `dbmate down` vraća prethodnu odluku o pristupu.

## Knjiga funkcija

Kad dvije grane u različitim migracijama zamijene istu funkciju, git ne vidi sukob, a kasnija migracija tiho vrati staro tijelo. Zato obje grane mijenjaju isti redak u `db/main/functions.sum`.

Kad migracija mijenja funkciju, njezina prava ili vlasnika:

1. Primijeni migracije na lokalnu bazu (`pnpm db:migrate`) i pokreni `pnpm db:functions`.
2. Pročitaj popis promijenjenih funkcija koji skripta ispiše. Na njemu smiju biti samo funkcije koje ova grana namjerno mijenja.
3. Dodaj `db/main/functions.sum` u isti commit.

Kad git javi sukob u knjizi ili CI javi neslaganje, **prvo usporedi tijela, a tek onda ponovno generiraj knjigu**. Skripta za svaku funkciju ispiše zadnje migracije u kojima se spominje. Tijelo iz zadnje migracije mora sadržavati promjene obiju grana. Ako neka nedostaje, dopuni svoju migraciju koja još nije u `mainu`, ili napiši novu. Nakon toga zadrži bilo koju stranu sukoba, primijeni spojene migracije i pokreni `pnpm db:functions`. Dok su u datoteci oznake sukoba, skripta je odbija prepisati. Samo ponovno generiranje sakrilo bi upravo gubitak koji knjiga treba pokazati.

### Otvorena grana iz vremena prije knjige

Vrijedi jednom, za svaku granu s migracijama koja je otvorena prije nego što je knjiga ušla u `main`. Grana bez migracija treba samo prvi korak.

1. Spoji `main` u svoju granu (`git merge origin/main`, bez rebasea) i riješi sukob u `migrations.sum` kao i dosad (`pnpm db:sum`). Knjiga funkcija prvi put dolazi iz `maina`, pa sukoba u njoj još nema.
2. Primijeni spojene migracije na praznu lokalnu bazu (`pnpm db:migrate`) i pokreni `pnpm db:functions`.
3. Usporedi ispisane funkcije s onima koje tvoje migracije namjerno mijenjaju. Za svaku koju je u međuvremenu promijenio i `main` provjeri sadrži li tvoje tijelo i tu promjenu: upravo to git ovdje još ne može javiti.
4. Commitaj `db/main/functions.sum`. Od tada git sam javlja sukob kad dvije grane promijene istu funkciju.

Sažeci su jednaki na PostgreSQL-u 16 i 17 (provjereno na svim funkcijama). CI računa na verziji 17, pa ona odlučuje ako se neka buduća funkcija ispiše drukčije.
