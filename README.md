# Ductura / server

Zajednički API za sva Ductura sučelja: prijava AAI@EduHr, ovlasti, baza i pozadinski poslovi.

## Preduvjeti

- Node.js 24 (`.nvmrc`; `engines` u `package.json` traži barem 24).
- Čeka: nadogradnja Nodea kad izdanje 24.x dobije ispravak [nodejs/node#66366](https://github.com/nodejs/node/issues/66366). Tada se podižu `.nvmrc` i bazne slike, a `--no-wasm-code-gc` briše iz `vitest.config.ts`.
- pnpm 10 (`packageManager` u `package.json`; najlakše preko `corepack enable`).

## Pokretanje

Server s prijavom preko simulatora AAI@EduHr, migracijama i izmišljenim ustanovama, jednom naredbom na Windowsu i Linuxu: `pnpm lokalno` ([docs/LOKALNO.md](docs/LOKALNO.md)).

```bash
pnpm install
pnpm build              # esbuild: server/server.ts -> dist/server.js i server/worker-main.ts -> dist/worker.js (bez source mapa)
pnpm start              # node --disallow-code-generation-from-strings dist/server.js (DAN-772); traži APP_DATABASE_URL, sluša na HOST:PORT (zadano 127.0.0.1:4000)
pnpm typecheck          # TypeScript strict, bez izlaznih datoteka
pnpm lint               # ESLint nad cijelim repoom, bez upozorenja
pnpm test               # unit, property i integration, jedan za drugim (bez baze)
pnpm test:unit
pnpm test:property
pnpm test:integration  # integracijski testovi; testne baze na PGliteu (test-support/database)
pnpm test:integration:pg # testovi ovlasti (*.pg.integration.test.ts) na pravom PostgreSQL-u; traže migrirane baze
pnpm test:equality      # test jednakosti (server/tests/equality)
pnpm test:database      # testovi migracija, zatim test:integration:pg; traže migrirane baze na 127.0.0.1:54329 i :54330 (posao database u CI-ju);
                        # klaster :54330 radi s wal_level=logical (compose postgres-logs; stari kontejner: docker compose up -d --force-recreate postgres-logs)
pnpm contracts:generate # ponovno generira server/contracts/generated i openapi/v1.json iz ugovora
pnpm contracts:breaking [ref] # ruši se kad ugovor lomi klijente openapi/v1.json na ref (zadano origin/main)
pnpm db:up              # lokalni PostgreSQL u Dockeru (compose.yaml) i sve migracije; db:up:native bez Dockera; db:seed učitava izmišljene podatke
pnpm db:sum             # ponovno računa db/main/migrations.sum (knjiga migracija; ručno se ne uređuje)
pnpm test:db:main       # pgTAP matrica glavne baze (db/main/tests); test:db:native podiže nativni stog i pokreće je
pnpm stog:gore          # cijeli lokalni stog (docs/lokalno/STOG.md); stog:dolje gasi, stog:zdravlje provjerava
pnpm dev:lazni-server   # lažni dev server iz @ductura/test-fakes (samo lokalni razvoj)
pnpm release:check      # provjera izdanja (release:stage, release:tag i release:tarball su dijelovi tog tijeka)
```

Pregled okoline za produkciju je u [docs/OPERATIONS.md](docs/OPERATIONS.md), postavljanje u [docs/DEPLOY.md](docs/DEPLOY.md) i [docs/STAGING.md](docs/STAGING.md). Kod je u TypeScriptu. Server se za pokretanje gradi u `dist/server.js`, a radnik u `dist/worker.js` (`pnpm build`); skripte i testovi se pokreću izravno (Node 24, `tsx`), bez koraka prevođenja. Neispravna okolina zaustavlja pokretanje prije slušanja, s izlaznim kodom 78 (`EXIT_CONFIGURATION`) i retkom `startup.refused` koji imenuje varijablu, nikad vrijednost (`server/config`). Baza se pri pokretanju ne otvara: `server/database` se spaja pri prvom upitu, jedan pool po bazi (`main`, `logs`, `legal`), pa baza koja ne radi ruši samo vlastite pozive (prijava `APP_DATABASE_URL`).

### Lokalni računi

`pnpm lokalno` i `pnpm db:seed` učitavaju `db/main/local/seed.sql`: izmišljene osobe, kolegije i rad u ustanovi `demo-fakultet` (Ductus#2028, SRV-01). Prijava je na stranici simulatora (`http://localhost:8090`), gumbom računa. Svi podaci su izmišljeni; prijava je samo lokalna (D-09).

| Račun                  | Uloga                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `demo-admin`           | administrator ustanove (imenovan kroz `appoint_institution_admin`)                                                                             |
| `demo-operater`        | lokalni operater: drugi administrator ustanove (isti RPC); u modelu nema vlastite uloge                                                        |
| `demo-mrezni-inzenjer` | mrežni inženjer (imenuje ga `demo-admin` kroz `appoint_network_engineer`); nije administrator, vidi samo ID-jeve i tehničke podatke, bez imena |
| `demo-teacher`         | nastavnik, nositelj triju kolegija; jednom otvorio rad `demo-student` (dnevnik pristupa)                                                       |
| `demo-teacher-2`       | nastavnica, suradnica (vodi grupu B)                                                                                                           |
| `demo-student`         | upisan u seminar, grupa A, obavijest potvrđena, rad otvoren                                                                                    |
| `demo-student-12`      | nije upisan (prazni „Moji zadaci”)                                                                                                             |
| `demo-student-2`       | studentica FSB-a (ustanova `fsb`, matična organizacija `fsb.demo.ductus.test`; kolegiji, zadaci i mentorstvo iz `demo-fsb.sql`)                |
| `demo-student-3`       | predaje rad o kućnom kompostiranju kroz `pnpm lokalno:predaje`                                                                                 |
| `demo-student-4`       | predaje osvrt o gradskim vrtovima nakon roka kroz istu naredbu                                                                                 |
| `demo-student-7`       | predaje esej u zadatku s dopuštenim uvozom (`UVOZ2026DEMO`); nastavnik ga vidi u pregledu predaja                                              |
| `demo-bez-uloge`       | djelatnik bez potvrđene uloge                                                                                                                  |

`demo-admin`, `demo-bez-uloge`, `demo-student-3` i `demo-student-4` su u `db/main/local/lazni-oidc-racuni.json` (`FAKE_OIDC_ACCOUNTS_FILE`); `demo-operater` je, kao `demo-teacher`, ugrađeni račun lažnog OIDC-a (`packages/test-fakes/oidc/accounts.ts`, gumb „Demo administrator ustanove”), kao i `demo-mrezni-inzenjer` (gumb „Demo mrežni inženjer”), a na lažnom dev poslužitelju je račun `operater`. Vlastita `.local/oidc-racuni.json` tu datoteku zamjenjuje pa za pripremu predaja mora sadržavati sve te račune (za predaje oba nova studentska računa, `demo-student-3` i `demo-student-4`). Kolegiji (2026./2027.) su „Seminar iz ekologije grada” (grupe A i B, `UPIS2026DEMO`), „Praktikum iz urbane sociologije” (bez zadatka, `PRAZNI2026DEMO`) i „Seminar iz urbane hidrologije” (zadatak „Kratki osvrt: gradski vrtovi” s isteklim rokom, `HIDRO2026DEMO`) i „Seminar iz akademskog pisanja” (zadatak „Esej: uvoz teksta” s dopuštenim uvozom, `UVOZ2026DEMO`). Stari kod seminara `STARI2025KOD` je istekao i zamijenjen je.

Za SRV-17 pokreni `pnpm lokalno`, a u drugom terminalu `pnpm lokalno:predaje`. Ako je stog pokrenut s `--izravno`, dodaj istu zastavicu i naredbi za predaje. Skripta preko `/api/v1` upisuje dva nova računa, potvrđuje obavijesti, zapisuje izmišljeni tekst i provjerava potpisanu potvrdu iste revizije pri ponovnom zahtjevu. Za `demo-student-3` provjeri stanje `submitted` u `GET /api/v1/student/assignment-work`. `demo-student-12` i dalje ima prazan popis kolegija. Ponovi naredbu za predaje i provjeri da se koristi ista potvrda.

Za taj prolaz stog treba montirane studentske rute za upis, zadatke, obavijest i potvrdu obavijesti te lokalnu pohranu evidencije i registrirani razvojni ključ za potpisivanje. Povezivanje tih preduvjeta s `pnpm lokalno` još je otvoreno na koordinaciji SRV-17.

## Struktura

| Mapa                | Sadržaj                                                                                                                                                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/`           | Kod poslužitelja i testovi uz njega                                                                                                                                                                                     |
| `openapi/`          | Objavljeni OpenAPI dokument `v1.json`, generiran iz ugovora                                                                                                                                                             |
| `server/contracts/` | Ugovor API-ja `/api/v1` (TypeBox): izvor validacije, OpenAPI-ja, tipova, klijenta i lažnog servera                                                                                                                      |
| `locales/`          | Tekstovi sučelja i poruka na hrvatskom i engleskom (`hr.json`, `hr.ts`, `en.ts`), paritet i provjere kataloga                                                                                                           |
| `db/`               | Tri baze: `db/main` (glavna), `db/logs` (zapisi), `db/legal` (pravni tekstovi); svaka ima `migrations/`, `migrations.sum` i pgTAP `tests/`; dimni test okruženja `db/tests/`                                            |
| `packages/`         | `@ductura/contracts` (zajednički vektori i katalog grešaka) i `@ductura/test-fakes` (lažni OIDC, lažni server i dev server, sat, usluge, FIDO2); test-fakes je samo devDependency                                       |
| `test-support/`     | Ostala pomagala za testove (`test-idp/`, `fake-kms/`, `malformed-signatures/`)                                                                                                                                          |
| `config/`           | Konfiguracija po fakultetima (`config/faculties`)                                                                                                                                                                       |
| `infra/`            | Dockerfile slike lažnog OIDC-a, PostgreSQL-a i weba (lokalni stog i CI)                                                                                                                                                 |
| `docs/`             | Dokumentacija na hrvatskom (`plan/` je snimka kanonskog plana, `contracts/` ugovori, `adr/`); vidi [Pravilnik koda](docs/CODE_STYLE.md) i [Kartu servera](docs/server-map.md) (područja, dopušteni uvozi, tok zahtjeva) |
| `scripts/`          | Alati repoa (lokalna lint pravila, gate, CI u `scripts/ci/`, `db/`, `lokalno/`, `stack/`, `release/`, skener zabranjenih izraza)                                                                                        |
| `spikes/`, `fuzz/`  | Istraživački pokusi (`spikes/`) i fuzz ulazi za DOCX (`fuzz/`); nisu dio produkcijskog koda                                                                                                                             |
| `tests/`            | Testovi alata repoa (lint, formatiranje), ugovora (`tests/contracts`) i sloja baze (`tests/db`)                                                                                                                         |

Kanonski [plan razvoja](https://github.com/ductura/.github/blob/main/docs/plan/PLAN.md) i njegov [detaljni katalog](https://github.com/ductura/.github/blob/main/docs/plan/PLAN-MIGRACIJE.md) nalaze se u repozitoriju `ductura/.github`; ovdje je samo snimka [docs/plan/PLAN-MIGRACIJE.md](docs/plan/PLAN-MIGRACIJE.md) koja se ne uređuje. Pravila za agente su u [CLAUDE.md](CLAUDE.md) i [AGENTS.md](AGENTS.md).

## Lint

`eslint.config.ts` provjerava cijeli repo. Ignorira samo izlaze alata (`node_modules/`, `dist/`, `coverage/`).

- Imena datoteka su kebab-case. Dopušten je samo `.ts`, a testovi završavaju na `.test.ts`, `.property.test.ts` ili `.integration.test.ts`.
- Imena su `camelCase`, `PascalCase` ili `UPPER_SNAKE`.
- Zabranjeni su `any`, `interface` (umjesto njega `type`) i `enum`.
- U drugu mapu uvozi se samo kroz njezin `index.ts`.
- Upravljački program baze (`pg`, `pg-*`, `postgres`) uvozi samo `server/database` i testovi baze u `tests/db/` (`no-restricted-imports` i `database-boundary/no-restricted-dynamic-imports`, iz Ductusa; testovi u `tests/lint/pg-import-boundary*.test.ts`). `snake_case` imena stupaca i postavki baze dopuštena su samo u tim dvjema mapama.
- Direktive u retku (`eslint-disable`) ne gase nijedno pravilo. Sama direktiva ruši `pnpm lint`.

Lokalna pravila su u `scripts/lint-rules/`, a testovi nad fixtureima u `tests/lint/rules.test.ts`.

## Formatiranje

Prettier (`.prettierrc.json`) formatira cijeli repo osim izlaza alata i generiranog koda (`.prettierignore`).

- `pnpm format` formatira, `pnpm format:check` samo provjerava; CI pokreće `pnpm format:check` i pada na neformatiranu datoteku.
- `pnpm install` postavlja lefthook (`lefthook.yml`): prije commita formatira staged datoteke i ponovno ih stavlja u commit. Datoteke koje nisu staged ne dira. Formatiranje radi `scripts/format-staged.ts`: Prettieru daje datoteke u dijelovima i bez cmd ljuske, pa velik commit (npr. spajanje maina sa stotinama datoteka) na Windowsu ne pada s „The command line is too long”.
- ESLint ne provjerava oblik koda: `eslint-config-prettier` je zadnji blok u `eslint.config.ts` i gasi svako pravilo koje bi se sukobilo s Prettierom.

Testovi su u `tests/format/format.test.ts`.

## Testovi

Vitest ima pet projekata. Projekt određuje sufiks datoteke, a `database` mapa `tests/db`. Testovi su samo u `server/`, `packages/`, `test-support/`, `scripts/`, `infra/`, `db/` i `locales/` (te `tests/`) sa sufiksom `.test.ts`; datoteka izvan toga ne pripada nijednom projektu i ne pokreće se. Projekt bez ijedne datoteke ruši pokretanje, zato `pnpm test` i CI pokreću projekte jedan po jedan.

| Projekt          | Datoteke                                                                                 | Što provjerava                                                                                                   |
| ---------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `unit`           | `{server,packages,test-support,tests,scripts,infra,db,locales}/**/*.test.ts`             | Pomoćne funkcije, memorijsku bazu, dimni test, lint pravila i formatiranje                                       |
| `property`       | `{server,packages,test-support,tests,scripts,infra,db,locales}/**/*.property.test.ts`    | Svojstva pravila pristupa (fast-check)                                                                           |
| `integration`    | `{server,packages,test-support,tests,scripts,infra,db,locales}/**/*.integration.test.ts` | HTTP poslužitelj od zahtjeva do odgovora                                                                         |
| `database`       | `tests/db/**/*.integration.test.ts` (izuzeti iz `integration`)                           | Migracije glavne baze, zaključavanje migracija i sloj baze (`withActor`, `openSession`) na pravom PostgreSQL-u   |
| `integration-pg` | `**/*.pg.integration.test.ts` (izuzeti iz `integration` i `database`)                    | Testovi ovlasti i paritet migracija PGlite/PostgreSQL ([test-support/database](test-support/database/README.md)) |

`pnpm cuvari` prije pusha pokreće samo provjere koje padaju zbog tuđe datoteke (popis ruta u testu odjave, ugovor, sažeci izvoza, brojevi migracija, i prema otvorenim PR-ovima). Popis i značenje ishoda su u [scripts/cuvari](scripts/cuvari/README.md).

Pristup sadržaju proizlazi iz odnosa, ne iz uloge. Provjerava ga baza (RLS i RPC), što čuva pgTAP matrica (`db/main/tests`); testovi ruta pokrivaju odbijanje tuđeg sadržaja gdje postoje.

Dimni test stvarnog poslužitelja: `server/server-smoke.integration.test.ts` gradi `dist/server.js` kao `pnpm build`, pokreće ga i provjerava granicu HTTP-a (zdravlje bez prijave, 401 bez sesije i za `Authorization: Bearer <id korisnika>`, 404 u formatu ugovora, 400 i 413 za neupotrebljivo tijelo, ništa od tijela u izlazu procesa). Naslijeđeni kostur (`server/app.ts`, `server/access.ts`, `server/store.ts`) uklonjen je u DAN-1537; isti test pada ako se vrati.

Svi podaci u testovima su izmišljeni (`student-a@primjer.invalid`).

## CI

`.github/workflows/ci.yml` (okidači: PR, a push u `main` i `migracija/kopija-ductus-backend`) ima tri posla uz zbirni `ci-ok`:

- `scope` razvrstava promjene (`scripts/ci/scope.ts`, pravila u [scripts/ci/README.md](scripts/ci/README.md)).
- `checks` („Provjere i testovi”) ima šest grana (`provjere`, `svojstveni`, `1/4` do `4/4`). Grana `provjere` pokreće statičke provjere (tipovi, knjiga migracija, Squawk, lint, formatiranje, poveznice dokumenata, test jednakosti, probno izdanje, zaštita ugovora, slike, SBOM), grana `svojstveni` svojstvene testove, a četiri numerirane grane dijele vitest projekte unit i integration po datotekama (`.github/workflows/shard-plan.ts`). PR samo s dokumentima ima jednu granu, `dokumenti`.
- `database` („PostgreSQL i pgTAP”) ima tri grane (`shard: [1, 2, 3]`). Podiže PostgreSQL 17 nativno iz PGDG repoa, bez Dockera, primjenjuje migracije kroz `scripts/db/migrate-locked.ts` i dijeli pgTAP matricu (`pnpm test:db:native`) te projekte `database` i `integration-pg` po izmjerenom trajanju (`.github/workflows/shard-plan.ts`; svaka grana počinje s trajanjem svojih pgTAP datoteka).
- `ci-ok` je jedini zbirni status. PR prema `main` ili `migracija/kopija-ductus-backend` (`DOCS_BASES` u `scripts/ci/scope.ts`) u kojem su samo dokumenti s točnog popisa (`DOCS_ONLY_PATHS` u `scripts/ci/docs-allowlist.ts`) radi samo formatiranje i provjeru poveznica dokumenata, preskače ostale provjere i posao baze i prolazi `ci-ok`; pad bilo kojeg potrebnog posla ruši `ci-ok`. Svaki push i PR prema drugoj grani uvijek rade puni profil.

Akcije su prikvačene na puni SHA. Uz `ci.yml` postoje `migrations-main.yml` (knjiga migracija i Squawk za svaki push na `main`), `engineering-gate.yml`, `release.yml`, `publish.yml`, `verapdf.yml`, `docx-provenance-spike.yml` i `lekta-izdanje.yml` (svaki dan traži novo Lektino izdanje i sprema zakrpu s popisom izmjena po fakultetima; ništa ne spaja). SBOM (CycloneDX) i provjera da produkcijski build odbija source mape rade u nozi „provjere” posla `checks` u `ci.yml`.

## Stanje servera

- Prijava: studenti i nastavnici se prijavljuju isključivo preko AAI@EduHr (D-09); tok i sesije su u `server/http/auth.ts` i `auth-flow.ts`, a `server/server.ts` ih montira kroz `createAuthRoutes`. Sesija je kolačić, a pristup sadržaju određuje baza iz odnosa (student u kolegiju, nastavnik zadatka, mentor rada). Privremena testna zamjena prijave (`Authorization: Bearer <id korisnika>`) uklonjena je s kosturom (DAN-1537) i ne radi.
- Lažni OIDC pružatelj (`packages/test-fakes/oidc/`, „Demo prijava”): samo lokalno i u CI-ju (D-09), računi su testni i nisu stvarni. Pokreće ga `pnpm lokalno` (port 8090) ili ručno `pnpm exec tsx packages/test-fakes/oidc/server.ts`. `FAKE_OIDC_MODE` bira način rada: `success` (zadano), `refuse`, `expired`, `unavailable`. S `NODE_ENV` različitim od praznog, `development` i `test` ne pokreće se.
- Baza: PostgreSQL 17, tri baze (`db/main`, `db/logs`, `db/legal`) s migracijama i RLS-om; web proces radi pod prijavom `ductus_app` kroz `withActor` (`server/database`). Memorijska baza kostura uklonjena je (DAN-1537).
- Pozadinski poslovi: prvi radnik (potpis potvrda na čekanju, `server/worker/signing`) postoje kao moduli (potpis potvrda, kontrolne točke rekonstrukcije, presuda predaje), a proces radnika gradi `server/worker-main.ts` u `dist/worker.js` i pokreće se odvojeno od web procesa ([server/worker/README.md](server/worker/README.md)).

## API

Ulaz `server/server.ts` montira rute ugovora `/api/v1` (health, ready, prijava, student, nastavnik, ustanova, evidencija, predaje, zapisi i druge). Aktualni popis operacija nalazi se u generiranom [OpenAPI dokumentu](openapi/v1.json); broj se ovdje ne prepisuje. Ugovorene, a nemontirane rute su u popisu `CONTRACT_ONLY` u `server/contracts/inventory.ts`; od ARH-SRV-8 to su tri rute profila rada (RAD-PROFIL). `tests/contracts/ops-events-step-8.test.ts` čuva da svaka ruta ugovora ima handler u tablici koju gradi `server/server.ts` ili je na tom popisu, a `tests/contracts/contract-only.test.ts` drži zamrznute popise zadataka. Popis ruta s pojedinostima je u ugovoru (`server/contracts/routes/`) i u [server/http/README.md](server/http/README.md), a ranija zbirka u [docs/vs1-rute.md](docs/vs1-rute.md).

Stare rute kostura `/api/documents` uklonjene su (DAN-1537) i odgovaraju 404.

Unutarnje rute poslužitelj–poslužitelj (Aplication_server → Institution_server, ugovor Ductus#2028 c.6993786629 §2) montira `server/server.ts`: `POST /internal/v1/institutions` i `GET /internal/v1/institutions/{slug}` (`server/http/internal-institutions.ts`). Traže `Authorization: Bearer` jednak varijabli `DUCTURA_PROVISIONING_TOKEN` (najmanje 32 znaka, samo iz okoline); bez nje obje vraćaju 404. Uz njih je `POST /internal/v1/operator-prijava/iskoristi` (`server/http/internal-operator-sign-in.ts`, ARH-S7c): razmjena jednokratnog koda prijave operatora uz `DUCTURA_OPERATOR_EXCHANGE_TOKEN`; kod izdaje `GET /api/v1/ops/aps-prijava` kad je postavljen `DUCTURA_APS_OPERATOR_LOGIN_URL`. Nisu dio javnog ugovora `/api/v1`. Od ARH-B5 (§2 v2) `POST` traži i `operatorSubject` (račun operatera na snazi; inače 403 `nije_operater`) i `requestRef`, i ide kroz istu domensku funkciju kao `POST /api/v1/ops/institutions` (`identity.create_institution`): isti validatori, isti redak u `audit.institution_onboarding_event`, sa `source = aps`. Ispravno tijelo v1 (bez oba nova polja) dobiva 503 bez tijela i ne upisuje ništa, jer pošiljatelj v1 400 smatra konačnim. Idempotentnost je po oznaci ustanove i podacima, ne po `requestRef`. Odbijeni pozivi 401 i 403 te tijelo v1 ostavljaju redak `internal_refusal` na stderr (id zahtjeva i zatvoreni kod, bez vrijednosti iz zahtjeva; uz 403 i `cause`: `not_operator`, `no_account` ili `application_admin`, koji pozivatelj ne dobiva). Prijavljeni račun čita `GET /api/v1/me` (§3.3).

## Ugovor API-ja (`server/contracts/`)

Ugovor je izvor koda (DAN-736, Ductura U4). Svaka ruta ima shemu u `server/contracts/routes/`: ulaz (parametri putanje, upit, tijelo, vrsta i najveća veličina tijela), uspješne odgovore, greške (status, zatvoreni kod i ključ za locales `errors.<kod>`) i „tko smije” (`access`, zatvoren skup). „Tko smije” je deklaracija; ovlast i dalje odlučuje baza. `server/contracts` uvozi samo `@sinclair/typebox`.

`pnpm contracts:generate` iz ugovora piše u `server/contracts/generated/`: `validate.ts` (validatori ulaza), `types.ts`, `client.ts` (fetch klijent, radi i izvan preglednika) i `fake-server/` (lažni server, U8: zahtjev koji odgovara vektoru iz `server/contracts/vectors/` dobiva točno taj odgovor, a kad ih odgovara više, prvi po redu u datoteci ili onaj koji imenuje zaglavlje `x-ductura-fake-vector`; ruta bez odgovarajućeg vektora 501 `not_implemented`, kriva metoda 405, ostalo 404 `not_found`). Lažni server je samo za testove: `eslint.config.ts` zabranjuje njegov uvoz izvan testova, `server/test-server/` i `test-support/`, a `server/contracts/fake-server-production.test.ts` provjerava da ga ulazna točka ne doseže. Uz njih piše objavljeni OpenAPI 3.1 dokument `openapi/v1.json`. Generirane datoteke se commitaju; test pada kad se razlikuju od novog generiranja.

### Verzija i zaštita od lomljenja (DAN-737, Ductura U5)

`info.version` u `openapi/v1.json` je `glavna.manja.zakrpa` iz `server/contracts/version.ts`. Glavna verzija je ona iz `API_PREFIX` (`/api/v1`) i imena datoteke. Svaka promjena dokumenta traži višu verziju: nova ruta ili polje podiže manju, promjena teksta zakrpu.

Promjena koja lomi postojeće klijente nije dopuštena unutar iste glavne verzije. CI na svakom PR-u pokreće `pnpm contracts:breaking` prema ciljnoj grani. Zaštita je zatvorena prema zadanome (Ductus#87, c.6880838648): sheme se normaliziraju (sortirani ključevi, bez `description`, `example`, `examples` i `title`), a svaka preostala razlika postojeće rute, parametra, polja, statusa (i statusa greške), zaglavlja ili `x-*` ključa ruši CI, bez zaključivanja o tome sužava li ili proširuje (`anyOf`, `format`, ograničenja). Sigurne su samo: nova ruta ili metoda; novo neobavezno polje u odgovoru; novo neobavezno polje u zahtjevu kad je objekt i prije i poslije zatvoren (`additionalProperties: false`), jer ga nijedan stari zahtjev nije mogao poslati; promjena `description`, `example`, `examples` ili `title`. Nalaz je oblika `GET /api/v1/x <JSON pointer>: field removed`. Lomljiva promjena je nova glavna verzija, novi dokument i nova putanja.

Popis ruta je preslika inventara iz Ductusa (`server/contracts/inventory.ts`). Ruta izvan inventara ruši test. Svaka datoteka inventara ima shemu; popis `PENDING` je prazan i smije se samo smanjivati. Trenutačnu verziju ugovora određuje [`API_VERSION` u `server/contracts/version.ts`](server/contracts/version.ts); ista vrijednost objavljuje se u `info.version` generiranog `openapi/v1.json`.
