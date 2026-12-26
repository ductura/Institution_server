# Staging: Render i Vercel

Server na stagingu diže se s `main` (SRV-STG-PRIPREMA-0912, uz Danielovu odluku). Do prijelaza 9. 12. 2026. staging se objavljivao s migracijskih grana (odluka vlasnika 23. 11. 2026., „b i a, postavi staging s migracijske grane”, Ductus#2055 c.7101552311). Kod servera se od 29. 11. 2026. razvija na `main` (migracijska grana spojena je u `main`, #1062, `5dc3a3b2`), pa `migracija/kopija-ductus-backend` (`55f7f2bf`) ostaje samo kao zapis staroga stanja. Na nju se ne grana i ne otvaraju PR-ovi zadataka:

| Dio                                    | Repo i grana                                                            | Gdje                                       |
| -------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------ |
| Server (`Institution_server`)          | `ductura/Institution_server`, `main`                                    | Render, Blueprint `render.staging.yaml`    |
| Front (`Institution_front_web_chrome`) | `ductura/Institution_front_web_chrome`, `migracija/kopija-ductus-front` | Vercel, projekt s korijenom `packages/app` |

U repou su samo imena i koraci. Tajne (lozinke, `OIDC_CLIENT_SECRET`, `DUCTURA_PROVISIONING_TOKEN`) upisuješ samo u Render i Vercel, nikad u repo ni u komentar. **Ništa se ne objavljuje dok Daniel ne kaže**: stvaranje Blueprinta u koraku 1 već je prvi deploy.

Na stagingu su samo izmišljeni podaci (`demo-*`, `db/main/local/seed.sql`). Prava prijava studenata ide samo kroz AAI@EduHr (D-09). Lažna OIDC prijava na stagingu radi samo u izričitom staging načinu koji uvodi STG-PRIJAVA (`DUCTURA_DEPLOYMENT=staging` i `APP_ORIGIN` koji nije produkcijska domena); produkcija je i dalje odbija. Nijedna ustanova još nije pristala biti matična za testni AAI@EduHr resurs, pa staging dobiva lažnog pružatelja kao **zasebnu Render uslugu** `ductura-fake-oidc-staging` (odluka vlasnika 23. 11. 2026., „Idemo B”; STG-OIDC), nikad kao rutu servera (U9). Testni AAI@EduHr klijent (a) je usporedan put: kad stigne, mijenjaju se samo varijable `DUCTUS_AUTH_PROVIDER` i `OIDC_*` servera (odjeljak „Prelazak na AAI@EduHr (a)”).

Produkcija ostaje u `render.yaml` i [DEPLOY.md](DEPLOY.md); ovaj dokument je ne mijenja.

## Datoteke

- `render.staging.yaml`: web usluga `ductura-institution-server-staging` (frankfurt, grana `main`, ista produkcijska faza `infra/web/Dockerfile`, bez `dockerTarget`, health check `GET /api/v1/health`, `autoDeployTrigger: "off"`) i dvije baze PostgreSQL 17: `ductura-institution-db-staging` (baza `ductus`) i `ductura-institution-logs-db-staging` (baza `ductus_logs`). Plan nije zadan, biraš ga u Renderu.
- `render.staging.yaml`, druga web usluga: `ductura-fake-oidc-staging` (lažni OIDC pružatelj, frankfurt, ista grana, slika `infra/fake-oidc/Dockerfile`, health check `GET /.well-known/openid-configuration`, `autoDeployTrigger: "off"`). Slika nosi samo izvorni kod pružatelja (`packages/test-fakes/oidc/`) i njegove ovisnosti iz lockfilea, bez `.env*` i bez ijedne tajne; `DUCTURA_DEPLOYMENT=staging` je u njoj fiksan, pa lokalni način u njoj ne radi.
- `infra/web/render-staging-blueprint.test.ts` (u `pnpm test`) drži `render.staging.yaml` usklađenim s kodom, s `render.yaml` i s ovim dokumentom (odjeljak „Provjera bez Rendera”).

`autoDeployTrigger: "off"` znači da push na granu ne objavljuje sam. Migracije pokrećeš ručno (korak 3), pa svaka objava ide redom: migracije, zatim **Manual Deploy** u Renderu.

## Prijelaz staginga na `main` (DEMO-SRV-MAIN)

Demo je do 10. 12. 2026. (Daniel 7. 12.). Staging se do sada objavljivao s `migracija/kopija-ductus-backend` (`55f7f2bf`), a `main` (`d74694ad`, provjereno 7. 12. 2026.) je otišao daleko ispred. Ovaj odjeljak je postupak i mjerenje prijelaza; ništa u njemu nije objavljeno ni migrirano (to radi samo Daniel). Dok ne kažeš, staging ostaje na migracijskoj grani.

**Što `main` dodaje prema stagingu**

- Migracije glavne baze: 45, sve iza vrha staginga (`20261221090000_session_idle_minutes`), niže redom. Nijedna migracija koja je već na stagingu nije izmijenjena ni preimenovana (D-91); migracije koje su samo na migracijskoj grani nema.
- Migracije baze zapisa: 1 (`20261118030000_log_owner_separation`), uloge i provjera razdvajanja vlasnika; pokreće se kao `ductus_logs_migrator` u bazi `ductus_logs` i na stagingu prolazi.
- Pravna baza: nema novih migracija (isti skup od dvije). Korak za pravnu bazu se ne ponavlja.

```text
20261221110000_pgboss_v48
20261221120000_assignment_copy_rubric
20261221130000_course_member_teacher_idx
20261221140000_assignment_milestones
20261221150000_assistant_practice_feedback
20261221190000_upcoming_deadlines
20261221200000_course_milestone_review
20261221210000_collaboration_revision_request_due
20261221220000_course_assignments_copy
20261221230000_open_work_v4
20261221240000_work_plan_version
20261221260000_isvu_sync_status
20261221270000_notification_questionnaire_opened
20261221280000_teacher_open_course
20261221290000_student_submitted_round
20261221320000_exercise_rubric_publication
20261221360000_exercise_rubric_definition
20261221370000_docx_v4_import_revision_link
20261221380000_izvor_potvrda_ukloni
20261221420000_student_enrollments
20261221430000_verzija_tocka
20261221450000_consultation_record_confirmation
20261221460000_operator_sessions_live
20261221500000_komentar_potvrda
20261221520000_komentar_vise_mjesta
20261221530000_institution_branding
20261221540000_student_reads_faculty_rules
20261221550000_rok_poglavlja
20261221560000_profil_alati
20261221570000_rok_fakulteta
20261221580000_notification_archive
20261221590000_rok_fakulteta_v2
20261221600000_rok_prijedlozi
20261221610000_notification_archive_mentor
20261221630000_student_assignment_progress
20261221640000_me_pins
20261221660000_evidence_owner_separation
20261221670000_worker_evidence_log
20261221690000_plan_term_aliases
20261221700000_ai_purpose_reasons
20261221710000_komentar_prijedlog
20261221720000_course_page
20261221740000_student_enrollments_semester
20261221750000_course_passing_rules
20261221760000_origin_composition_counts
```

**Stanje staginga je pretpostavka.** Popis gore vrijedi ako je staging na vrhu `migracija/kopija-ductus-backend` @ `55f7f2bf`: glavna baza `20261221090000`, baza zapisa `20261118020000`, pravna baza `20261118160000`. Daniel to potvrđuje u srijedu, prije koraka 3, ovim upitom na sve tri baze (kao vlasnik):

```sh
for u in "$STG_MAIN_OWNER_URL" "$STG_LOGS_OWNER_URL" "$STG_LEGAL_OWNER_URL"; do
  psql "$u" -At -c "SELECT current_database(), count(*), max(version) FROM public.schema_migrations"
done
```

| Baza           | Očekivano (broj / zadnja verzija) | Stvarno 9. 12. (upisuje Daniel) |
| -------------- | --------------------------------- | ------------------------------- |
| `ductura`      | 308 / `20261221090000`            |                                 |
| `ductus_logs`  | 8 / `20261118020000`              |                                 |
| `ductus_legal` | 2 / `20261118160000`              |                                 |

Ako se stvarno stanje razlikuje, ne migriraj: `release:migrate` bi u preflightu ionako stao (`applied_unknown` ili `out_of_order`), a popis migracija gore ne vrijedi. Javi orkestratoru.

**Provjereno 8. 12. 2026. na `main` @ `5e92cd61`** (SRV-STG-PRIPREMA-0912; PostgreSQL 17.7 kao na Renderu, prenosivi paket s `get.enterprisedb.com` preko HTTPS-a, SHA-256 zipa `2AACC055D9BAC49763AC0164759C13866BC0235123D7FFDBB6A6AAA20DC25D9A`; EDB uz paket ne objavljuje kontrolni zbroj. Klaster samo na `127.0.0.1`, samo izmišljeni podaci, poslije obrisan. Vlasnik baze `LOGIN CREATEROLE CREATEDB` bez superusera):

- **Put staginga, 55f7f2bf → main:** koraci 3 i 4 s datotekama `55f7f2bf` i `dbmate up --strict` daju točno pretpostavljeno stanje (308 / `20261221090000`, 8 / `20261118020000`); stari seed (korak 6, `rolbypassrls` = `f`) prolazi. Zatim `migrator.sql` iz `main` i `migrate-locked.ts`: glavna baza 308 → 353, baza zapisa 8 → 9, bez greške. Novi seed (korak 6, `f`) dvaput prolazi; pravilo `teacher_role_event_owner` i prisilni RLS ostaju. Poslije seeda postoje `demo-operater` (admin), `demo-teacher` i `demo-teacher-2` (nastavnici), `demo-student` i `demo-student-12`, svi s issuerom staginga, te ustanove `demo-fakultet`, `demo-fakultet-b` i `demo-bez-prijave`, 4 kolegija i 5 zadataka.
- **Prazna baza → main:** korisnik `BYPASSRLS` (put `rolbypassrls = t` iz koraka 6): koraci 3–4, `migrate-locked` za sve tri baze daje 353 / `20261221760000`, 9 / `20261118030000` i 2 / `20261118160000`; seed dvaput zaredom bez greške, isti demo računi i uloge kao gore (7 računa na izdavatelju staginga, 2 admina, 2 nastavnika).
- **Proba povratka** ([OPERATIONS.md](OPERATIONS.md) §4.2): `pnpm db:migration-drill 20261221090000` → `ok: true` (308 migracija do vrha staginga, 222 tablice i 314 izmišljenih redaka, kopija, migracija do `20261221760000`, vraćanje kopije daje istu shemu, retke i verzije). Trajanja: do vrha staginga 19,4 s, kopija 2,1 s, HEAD 2,0 s, vraćanje 8,4 s.
- **Pravna baza:** `20261115130000_roles.sql` je u #1346 (PROD-PRAVNA-MIGR) izmijenjen nakon što je na stagingu primijenjen, ali samo unutar jednokratnog bloka `DO $$…$$` koji ne ostavlja trajni objekt. dbmate primijenjenu verziju preskače bez usporedbe sadržaja, a `release:migrate` datoteke uspoređuje samo s `migrations.sum`. Zato nema drifta, nema čekajućih pravnih migracija i nije potrebna nova migracija; pravna baza se pri prijelazu ne dira.

**Provjereno na `main` @ `d74694ad`** (PostgreSQL 16, vlasnik baze `LOGIN CREATEROLE CREATEDB` bez superusera i bez `BYPASSRLS`, kao na Renderu; svi izmišljeni podaci):

- Koraci 3 i 4 iz početnog stanja: uloge, `migrator.sql` i sve migracije glavne baze i baze zapisa prolaze.
- Seed (korak 6) prolazi kao superuser, i drugi put bez novih redaka. Kao vlasnik bez superusera prvi dio prolazi, a puni seed prolazi uz jednu izmjenu opisanu u koraku 6 (provjera v4 u seedu traži pravo koje vlasnik nema); bez te izmjene pada.
- `infra/web/render-staging-blueprint.test.ts` prolazi. Nije provjereno: stvarni deploy, `release:migrate` protiv Rendera i `docker build` slike lažnog OIDC-a (Daniel ili CI).

**Što `main` nema, a migracijska grana ima** (ne gubi se prijelazom samo ako se prenese; sve je izvan putanje ovog zadatka, pa je prijavljeno orkestratoru kao otvoreno):

- `render.staging.yaml` na `main` sad navodi `DUCTUS_KMS_PROVIDER`, `DUCTUS_KMS_KEY_ID`, `DUCTUS_KMS_REGION`, `AWS_ACCESS_KEY_ID` i `AWS_SECRET_ACCESS_KEY` kao na migracijskoj grani, uz `SENTRY_DSN`. Sve su `sync: false`, pa sinkronizacija Blueprinta vrijednosti koje već stoje u Renderu ne dira; ne upisuj ih ponovno. Bez KMS varijabli `/ready` javlja `signing: nedostupno`, a commit rada 503 `signing`.
- `scripts/staging/pravna-baza.sh` i `pravna-baza.sql` (jednokratno postavljanje pravne baze, već izvršeno 29. 11.) i dokumenti `docs/PRODUKCIJA.md`, `docs/PRVI-ADMINISTRATOR.md`, `docs/plan/PRODUKCIJA-INFRA.md` postoje samo na migracijskoj grani.
- `render.staging.yaml` i njegov test traže granu `main` (od SRV-STG-PRIPREMA-0912, uz Danielovu odluku).

**Što Daniel radi za prijelaz, redom**

1. Na računalu: repo na `main` @ commit koji ćeš objaviti, `pnpm install`. Migracije i kod moraju biti iz istog commita.
2. Migriraj **prije** deploya, s `pnpm release:migrate` ([OPERATIONS.md](OPERATIONS.md) §4.1 i §4.3): `--database main`, zatim `--database logs`. Skripta radi preflight prema knjizi, kopiju prije migracije, migraciju i provjeru `/api/v1/ready`; bez toga nema kopije za put natrag. Pravna baza se ne migrira.
3. Odluči o grani. `render.staging.yaml` s testom već traži `main`, pa sinkronizacija Blueprinta obje usluge (`ductura-institution-server-staging` i `ductura-fake-oidc-staging`) prebacuje na `main`. Isto se može ručno u Renderu: **Settings → Branch** → `main`. `autoDeployTrigger` ostaje `"off"`, pa push ne objavljuje sam. Sinkronizacija Blueprinta ipak može objaviti pogođene usluge ([DEPLOY.md](DEPLOY.md), „Objava na produkciju”), pa ide tek nakon migracija iz koraka 2.
4. U Renderu **Manual Deploy** obje usluge na istom commitu `main`: prvo `ductura-fake-oidc-staging`, zatim `ductura-institution-server-staging`.
5. Provjeri po koraku 7. Novi seed (administrator `demo-operater`, mentorstvo i praksa `demo-student`, kolegij za uvoz) postoji samo ako ga ponovno pustiš po koraku 6; seed je rerun-siguran i ništa ne briše.

**Povratak ako prijelaz ne uspije** (samo Daniel; pravila su u [OPERATIONS.md](OPERATIONS.md) §4.1 i §5, staging ide samo naprijed ili iz kopije, nikad `dbmate rollback`):

1. **`release:migrate` stao s izlazom 2** (preflight, npr. `applied_unknown`): ništa nije promijenjeno. Ne objavljuj, staging ostaje na `55f7f2bf`; javi orkestratoru.
2. **Izlaz 1, „applied in this run: none”:** baza je u stanju prije prijelaza. Ne objavljuj; staging radi dalje na starom commitu.
3. **Izlaz 1 nakon što je dio migracija ušao, ili kvar nakon deploya:** stari proces ne zna nove stupce, pa se ne vraća sam. Ili se piše forward-fix migracija kroz PR (§5), ili se vraća kopija iz koraka 2 naredbom koju je `release:migrate` ispisao: `pnpm backup:restore '<put skupa>' main --remote` u **novu praznu** bazu, s `DUCTURA_RESTORE_CONFIRM` jednakim njenom imenu. Isto za `logs` ako je i ona migrirana.
4. Nakon vraćanja kopije: u Renderu `APP_DATABASE_URL` i `AUTH_DATABASE_URL` (i `LOGS_DATABASE_URL`, ako je vraćena i baza zapisa) na vraćenu bazu, grana usluga natrag na `migracija/kopija-ductus-backend` (ili Blueprint s te grane), **Manual Deploy** `55f7f2bf` na obje usluge, zatim provjera po koraku 7. Podaci upisani između kopije i vraćanja se gube i bilježe.
5. Pravna baza se u prijelazu ne mijenja, pa za nju nema povratka.

## Staging na Neonu

Odluka vlasnika 18. 12. 2026. (baze na Neonu, API na Renderu) vrijedi i za staging kad ga Daniel prebaci; dotad vrijede Render baze iz `render.staging.yaml` i koraci niže. Pravila za adrese, upit i granice prijava su u [DEPLOY.md](DEPLOY.md), „Baza na Neonu”. Na stagingu su samo izmišljeni podaci, pa prijenosa nema:

1. Dva zasebna Neon projekta za staging, nikad grana produkcijskog projekta (grana bi kopirala produkcijske podatke).
2. Koraci 3, 4 i 6 niže s direktnim adresama vlasnika na Neonu umjesto **External Database URL**. Neonov vlasnik ima `BYPASSRLS`, pa u koraku 6 očekuj put `rolbypassrls = t`.
3. Na svaku prijavu iz koraka 4 obje granice: `ALTER ROLE ductura_stg_app SET statement_timeout = '15s'` i `ALTER ROLE ductura_stg_app SET idle_in_transaction_session_timeout = '10s'` (isto za `ductura_stg_auth`, `ductura_stg_logs` i `ductura_stg_legal`; za prve dvije nakon `SET ROLE ductus_migrator`).
4. U koraku 5 umjesto internog hosta ide pooled adresa s upitom iz [DEPLOY.md](DEPLOY.md), zatim **Manual Deploy** i provjera da `/api/v1/ready` vraća 200.
5. Povrat: stare adrese u varijable i **Manual Deploy**. Render baze staginga ostaju dok ih Daniel ne obriše; brisanje iz `render.staging.yaml` je zaseban PR.

## Što Daniel radi, redom

Potrebno na računalu: repo `Institution_server` na točno onom commitu koji je objavljen na stagingu (grana iz Blueprinta, `main`), jer migracije i kod moraju biti iz istog commita, `pnpm install` (daje `dbmate`), `psql` 15 ili noviji (zbog `\getenv`) i `perl`. Naredbe su za bash (Git Bash ili WSL na Windowsu) i pokreću se u korijenu repoa.

Koraci 3, 4 i 6 postoje i kao jedna skripta: `bash scripts/staging/baze.sh 3|4|6|sve`. Adrese baza i lozinke traži skriveno i smije se pokrenuti ponovno. Ako se skripta i ovaj dokument razlikuju, vrijedi dokument, a skripta se usklađuje u istom PR-u.

### 1. Render: Blueprint

1. **New → Blueprint**, repo `ductura/Institution_server`, grana `main`, **Blueprint Path** `render.staging.yaml`.
2. Render stvori uslugu i obje baze i traži vrijednosti varijabli sa `sync: false`. Upiši ih po tablici u koraku 5; one koje još nemaš (prijave baza, adresa fronta) upiši kad ih dobiješ u koracima 2 do 4. Prazni ostaju `EVIDENCE_STORAGE_DOMAINS` dok pohrana ne prođe ugovorni test (korak 5) i `LEGAL_DATABASE_URL` dok pravna baza nije postavljena (korak 4).
3. Prvi deploy pada (server bez ispravnog `APP_DATABASE_URL` izlazi s kodom 78) dok ne napraviš korake 3 i 4. To je očekivano.
4. Zapiši adresu usluge, npr. `https://ductura-institution-server-staging.onrender.com`, i za obje baze **External Database URL** (URL vlasnika baze). URL vlasnika služi samo za korake 3 i 4 s tvog računala; nikad ne ide u varijable usluge.

### 1b. Lažni OIDC pružatelj: usluga `ductura-fake-oidc-staging`

Blueprint iz koraka 1 stvara i ovu uslugu. Ona je pružatelj prijave dok vrijedi (b): stranica „Demo prijava” s oznakom „Samo testno okruženje”, samo izmišljeni računi `demo-*` (bez obrasca za račun bilo koje ustanove), i svaki odgovor nosi zaglavlje `X-Ductura-Deployment: staging`. Pokreće se samo uz ispravne vrijednosti; inače izlazi, a log imenuje varijablu (nikad vrijednost). Opis pravila: `packages/test-fakes/oidc/README.md`, odjeljak „Staging način”.

1. Zapiši adresu usluge, npr. `https://ductura-fake-oidc-staging.onrender.com`. To je `ISSUER` ove usluge i `OIDC_ISSUER` servera (korak 5), bez kose crte na kraju.
2. U **ductura-fake-oidc-staging → Environment** upiši:

| Ime                       | Vrijednost na stagingu                                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ORIGIN`              | isto kao `APP_ORIGIN` servera (korak 2.5); samo https podrijetlo, nikad `ductura.org` ni njegove poddomene                             |
| `ISSUER`                  | adresa ove usluge iz 1b.1; samo https podrijetlo javnog hosta izvan `ductura.org` i poddomena, bez putanje, kose crte na kraju i porta |
| `FAKE_OIDC_CLIENT_SECRET` | nova vrijednost, najmanje 32 znaka (npr. `openssl rand -base64 32`); ista vrijednost ide u `OIDC_CLIENT_SECRET` servera                |
| `FAKE_OIDC_COOKIE_KEY`    | druga nova vrijednost, najmanje 32 znaka, različita od tajne klijenta; potpisuje kolačiće pružatelja i nikamo drugamo ne ide           |

`DUCTURA_DEPLOYMENT`, `NODE_ENV`, `PORT` i `FAKE_OIDC_ACCOUNTS_FILE` se ne upisuju: staging način je u slici, `PORT` postavlja Render, a datoteka računa je u stagingu zabranjena.

Povratne adrese su zadane i sve su na `APP_ORIGIN`: prijava `/api/v1/auth/callback`, nakon odjave `/` (DAN-212: zadana vrijednost u `server/external/srce-auth/config.ts`, a lažni pružatelj ima `POST_LOGOUT_PATH = "/"` u `packages/test-fakes/oidc/staging.ts`) i odjava s pružatelja `/api/v1/auth/backchannel-logout` (Vercel ih prosljeđuje serveru). Odgovaraju `OIDC_REDIRECT_URI` i `OIDC_POST_LOGOUT_REDIRECT_URI` servera iz koraka 5. Adresu izvan `APP_ORIGIN` (i `REDIRECT_URI`, `POST_LOGOUT_REDIRECT_URI` ili `BACKCHANNEL_LOGOUT_URI` ako ih netko upiše) pružatelj odbija pri pokretanju. ID klijenta je stalan: `ductura-staging`.

3. Kad je `APP_ORIGIN` poznat (korak 2), **Manual Deploy** ove usluge. Provjera: `GET <ISSUER>/.well-known/openid-configuration` vraća 200, polje `issuer` jednako je `ISSUER`, a odgovor nosi `X-Ductura-Deployment: staging`.

### 2. Vercel: front

1. **Add New → Project**, uvezi `ductura/Institution_front_web_chrome`.
2. **Root Directory**: `packages/app`. Framework je Next.js (`packages/app/vercel.json` već zadaje naredbe instalacije i gradnje).
3. **Settings → Environments → Production → Branch Tracking**: grana `migracija/kopija-ductus-front`. Tako stalna adresa projekta (`https://<projekt>.vercel.app`) prati migracijsku granu.
4. Varijabla okoline (Production): `INSTITUTION_SERVER_URL` = adresa usluge iz koraka 1.4, bez kose crte na kraju. Čita se pri gradnji (`packages/app/src/rewrites.ts`), pa nakon promjene pokreni **Redeploy**.
5. Zapiši stalnu adresu projekta, npr. `https://ductura-staging.vercel.app`. Ona je `APP_ORIGIN` servera. Front je pod `/aplikacija` (`basePath` u `packages/app/next.config.ts` fronta, DAN-1574), a `/api/v1/*` Vercel prosljeđuje serveru.

### 3. Glavna baza `ductura`: uloge i migracije

Vlasnik baze na Renderu nije superuser. Lokalno `db/main/local/migrator.sql` radi kao superuser, pa na Renderu ide jedan korak prije njega: vlasnik sam stvori `ductus_migrator` i pritom dobije SET i INHERIT nad njim. Bez toga `ALTER DATABASE ... OWNER TO ductus_migrator` pada („must be able to SET ROLE”), a nakon prve migracije vlasnik više ne bi mogao ni spojiti se na bazu jer migracije oduzimaju CONNECT svima osim vlasnika baze.

Render bazi zadanoj s `databaseName: ductura` može dati ime sa sufiksom (npr. `ductura_ab12`), a `migrate-locked.ts` za glavnu bazu prima samo ime `ductura` (staro ime `ductus` više ne prolazi otkad je staging 29. 11. 2026. preimenovan). Tada vlasnik na istoj instanci stvori bazu `ductura`, a URL vlasnika i internih prijava pokazuje na nju. Baza sa sufiksom ostaje prazna. Na novoj bazi shema `public` pripada `pg_database_owner` kao lokalno, a na bazi koju je stvorio Render (i kad joj je ime točno `ductura`) pripada Renderovom korisniku, pa se vlasništvo vraća na `pg_database_owner` prije `migrator.sql` (inače `ductus_migrator` ne može stvoriti `public.schema_migrations`). Korak je idempotentan. Postojeći staging je 29. 11. 2026. prešao na `ductura` preimenovanjem (`ALTER DATABASE ductus RENAME TO ductura` dok je usluga suspendirana), pa na njemu novu bazu ne treba stvarati.

```sh
# URL vlasnika iz Rendera (External Database URL), samo u ovoj ljusci.
export STG_MAIN_OWNER_URL='postgres://...frankfurt-postgres.render.com/ductura?sslmode=require'
# Ako Render u URL-u ima drugo ime baze (npr. /ductura_ab12): stvori ductura i prebaci URL na nju.
printf '%s\n' "SELECT 'CREATE DATABASE ductura' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'ductura')" '\gexec' \
  | psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q
# zatim u STG_MAIN_OWNER_URL zamijeni ime baze s /ductura

# Vlasništvo sheme public natrag na pg_database_owner (Render ga daje svom korisniku).
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q -c "DO \$\$ BEGIN
    IF (SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'public') <> 'pg_database_owner' THEN
      ALTER SCHEMA public OWNER TO pg_database_owner;
    END IF;
  END \$\$"

psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -c "SELECT rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname = current_user"
# rolcreaterole mora biti t; bez toga stani i javi u Owner queue (B0.1).
# rolbypassrls zapiši: o njemu ovisi korak 6.

psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "SET createrole_self_grant = 'set, inherit'" \
  -c "CREATE ROLE ductus_migrator NOLOGIN NOSUPERUSER CREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS"
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q -f db/main/local/migrator.sql
node scripts/db/migrate-locked.ts --url "$STG_MAIN_OWNER_URL&role=ductus_migrator"
```

`createrole_self_grant` vrijedi samo za tu jednu naredbu `CREATE ROLE`. Grupne uloge zatim stvara `migrator.sql` kao `ductus_migrator`, s istim članstvima kao lokalno. Ovo je prvo postavljanje. Svaka sljedeća objava migrira se s `pnpm release:migrate` (preflight prema knjizi, kopija prije migracije, `migrate-locked.ts`, provjera `/api/v1/ready`; [OPERATIONS.md](OPERATIONS.md) §4.1 i §4.3), a ne ponavljanjem zadnjeg retka: tako postoji kopija za put natrag (§5 istog dokumenta). Dok grana iz Blueprinta nema `scripts/operations/release-migrate/` (stiže iz `main`), vrijedi zadnji redak (migracije su idempotentne; runner drži zaključavanje, D-91).

### 4. Prijave procesa i baza zapisa

Lokalne datoteke prijava (`app-login.sql`, `auth-login.sql`, `worker-login.sql`) odbijaju TCP i nose lokalne lozinke, pa se na stagingu iste prijave rade ručno, s tvojim lozinkama (najmanje 16 znakova, generiraj ih npr. `openssl rand -base64 24`). Lozinke psql čita iz okoline (`\getenv`), pa ne ulaze u povijest naredbi ni u argumente procesa. Worker na stagingu ne postoji, pa ni njegova prijava. U Git Bashu `MSYS2_ENV_CONV_EXCL` sprječava da se lozinka koja počinje s `/` pretvori u Windows putanju prije psql-a.

```sh
export MSYS2_ENV_CONV_EXCL='STG_APP_PASSWORD;STG_AUTH_PASSWORD;STG_LOGS_PASSWORD'
read -rs STG_APP_PASSWORD && read -rs STG_AUTH_PASSWORD && export STG_APP_PASSWORD STG_AUTH_PASSWORD
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
\getenv app_password STG_APP_PASSWORD
\getenv auth_password STG_AUTH_PASSWORD
SET ROLE ductus_migrator;
CREATE ROLE ductura_stg_app LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE ductura_stg_auth LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
SELECT format('ALTER ROLE ductura_stg_app PASSWORD %L', :'app_password') \gexec
SELECT format('ALTER ROLE ductura_stg_auth PASSWORD %L', :'auth_password') \gexec
GRANT ductus_app TO ductura_stg_app WITH INHERIT TRUE, SET FALSE;
GRANT ductus_auth TO ductura_stg_auth WITH INHERIT TRUE, SET FALSE;
RESET ROLE;
SQL
```

Baza zapisa (`ductus_logs`, druga instanca) ide isto: ime baze mora biti točno `ductus_logs` (ako Render da sufiks, na istoj instanci `CREATE DATABASE ductus_logs` i URL na nju, kao u koraku 3), vlasništvo sheme `public` vraćeno na `pg_database_owner`, zatim `ductus_logs_migrator` s SET i INHERIT, zatim `db/logs/local/migrator.sql`, migracije i jedna prijava, član `ductus_logs_writer`.

```sh
export STG_LOGS_OWNER_URL='postgres://...frankfurt-postgres.render.com/ductus_logs?sslmode=require'
# Ako Render u URL-u ima drugo ime baze (npr. /ductus_logs_ab12): stvori ductus_logs i prebaci URL na nju.
printf '%s\n' "SELECT 'CREATE DATABASE ductus_logs' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'ductus_logs')" '\gexec' \
  | psql "$STG_LOGS_OWNER_URL" -v ON_ERROR_STOP=1 -q
# zatim u STG_LOGS_OWNER_URL zamijeni ime baze s /ductus_logs
# Render shemu public daje svom korisniku; lokalno je vlasnik pg_database_owner.
psql "$STG_LOGS_OWNER_URL" -v ON_ERROR_STOP=1 -q -c "DO \$\$ BEGIN
    IF (SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'public') <> 'pg_database_owner' THEN
      ALTER SCHEMA public OWNER TO pg_database_owner;
    END IF;
  END \$\$"
psql "$STG_LOGS_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "SET createrole_self_grant = 'set, inherit'" \
  -c "CREATE ROLE ductus_logs_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS"
psql "$STG_LOGS_OWNER_URL" -v ON_ERROR_STOP=1 -q -f db/logs/local/migrator.sql
node scripts/db/migrate-locked.ts --database logs --url "$STG_LOGS_OWNER_URL&role=ductus_logs_migrator"

export MSYS2_ENV_CONV_EXCL='STG_APP_PASSWORD;STG_AUTH_PASSWORD;STG_LOGS_PASSWORD'
read -rs STG_LOGS_PASSWORD && export STG_LOGS_PASSWORD
psql "$STG_LOGS_OWNER_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
\getenv logs_password STG_LOGS_PASSWORD
CREATE ROLE ductura_stg_logs LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
SELECT format('ALTER ROLE ductura_stg_logs PASSWORD %L', :'logs_password') \gexec
GRANT ductus_logs_writer TO ductura_stg_logs WITH INHERIT TRUE, SET FALSE;
SQL
```

Iz toga slažeš URL-ove za Render: korisnik i lozinka prijave, host je **Internal** host baze iz Rendera (promet ostaje u Renderovoj mreži), baza `ductus` ili `ductus_logs`, npr. `postgres://ductura_stg_app:<lozinka>@<interni-host>/ductus`. Zatim `unset STG_APP_PASSWORD STG_AUTH_PASSWORD STG_LOGS_PASSWORD`.

**Pravna baza `ductus_legal`** je u instanci glavne baze i postavlja se istim standardnim postupkom (PROD-PRAVNA-MIGR): vlasnik na istoj instanci stvori bazu `ductus_legal`, sam stvori `ductus_legal_migrator` sa SET i INHERIT, pokrene `db/legal/local/migrator.sql` (stvara `ductus_legal_app` i predaje bazu migratoru), zatim migracije kao `ductus_legal_migrator` i jednu prijavu, člana `ductus_legal_app`. Na novoj bazi shema `public` već pripada `pg_database_owner`.

Vlasnik pri stvaranju uloga dobiva ADMIN nad njima (PostgreSQL 16, dodjela bootstrap superusera bez SET i INHERIT). Prva pravna migracija (`db/legal/migrations/20261115130000_roles.sql`) i `migrator.sql` dopuštaju ADMIN samo u tom obliku i samo vlasniku, koji je jedini član migratora i mora biti prijava s CREATEROLE koja je migratora sama stvorila (vlasnička iznimka od D-91, Daniel 7. 12. 2026., Ductus#2064 c.7483077255). Drugi član migratora, grupna uloga u `ductus_legal_app` ili ADMIN bilo koga drugog zaustavlja i migraciju i `migrator.sql`. Svaka sljedeća objava migrira se s `pnpm release:migrate --database legal` ([OPERATIONS.md](OPERATIONS.md) §4.1).

```sh
# URL vlasnika iz koraka 3, s imenom baze /ductus_legal umjesto /ductura.
export STG_LEGAL_OWNER_URL='postgres://...frankfurt-postgres.render.com/ductus_legal?sslmode=require'
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q -f db/legal/local/create-database.sql
psql "$STG_LEGAL_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "SET createrole_self_grant = 'set, inherit'" \
  -c "CREATE ROLE ductus_legal_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS"
psql "$STG_LEGAL_OWNER_URL" -v ON_ERROR_STOP=1 -q -f db/legal/local/migrator.sql
node scripts/db/migrate-locked.ts --database legal --url "$STG_LEGAL_OWNER_URL&role=ductus_legal_migrator"

export MSYS2_ENV_CONV_EXCL='STG_APP_PASSWORD;STG_AUTH_PASSWORD;STG_LOGS_PASSWORD;STG_LEGAL_PASSWORD'
read -rs STG_LEGAL_PASSWORD && export STG_LEGAL_PASSWORD
psql "$STG_LEGAL_OWNER_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
\getenv legal_password STG_LEGAL_PASSWORD
CREATE ROLE ductura_stg_legal LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
SELECT format('ALTER ROLE ductura_stg_legal PASSWORD %L', :'legal_password') \gexec
GRANT ductus_legal_app TO ductura_stg_legal WITH INHERIT TRUE, SET FALSE;
SQL
```

`createrole_self_grant` vrijedi samo za tu jednu naredbu `CREATE ROLE`, pa `ductus_legal_app` vlasnik stvara bez SET i INHERIT. URL za Render slažeš kao za ostale baze: `postgres://ductura_stg_legal:<lozinka>@<interni-host>/ductus_legal`, zatim `unset STG_LEGAL_PASSWORD`. Jednokratni `scripts/staging/pravna-baza.sh` (samo na grani `migracija/kopija-ductus-backend`) se više ne koristi: nakon njega nitko ne može ponovno pokrenuti migrator (Otvoreno).

**Postojeća pravna baza na stagingu** postavljena je jednokratnim postupkom bez superusera: `bash scripts/staging/pravna-baza.sh` (koraci i razlozi u zaglavlju skripte; skripta postoji na grani `migracija/kopija-ductus-backend`, ne na `main`, vidi „Prijelaz staginga na `main`”). Postavljena je 29. 11. 2026.: obje pravne migracije, 8/8 provjera vlasnika i 9/9 provjera aplikacijske prijave `ductura_stg_legal`. **Ograničenje:** poslije postavljanja nitko bez superusera ne može ponovno pokrenuti `ductus_legal_migrator`, pa nova pravna migracija na ovoj instanci traži novu instancu ili novu pravnu migraciju (pod „Otvoreno”). Na novom stagingu bez te baze `LEGAL_DATABASE_URL` ostaje prazan. Server pravnu bazu danas koristi samo u izvještaju stanja: `/api/v1/health` i `/api/v1/ready` odgovaraju 200 i bez nje.

### 5. Varijable usluge na Renderu

Upisuješ ih u **ductura-institution-server-staging → Environment**, ovim redom: prvo prijave baza (korak 4), zatim adresa fronta (korak 2), zatim prijava.

| Ime                                                             | Vrijednost na stagingu                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DUCTURA_DEPLOYMENT`                                            | `staging`; bez nje produkcijska gradnja odbija lažni pružatelj (STG-PRIJAVA)                                                                                                                                                                                                                                                                                                      |
| `APP_ORIGIN`                                                    | stalna adresa Vercel projekta iz koraka 2.5, samo podrijetlo, npr. `https://ductura-staging.vercel.app`; nikad `ductura.org` ni `www.ductura.org`                                                                                                                                                                                                                                 |
| `APP_DATABASE_URL`                                              | prijava `ductura_stg_app` u `ductura` (interni host)                                                                                                                                                                                                                                                                                                                              |
| `AUTH_DATABASE_URL`                                             | prijava `ductura_stg_auth` u `ductura` (interni host)                                                                                                                                                                                                                                                                                                                             |
| `LOGS_DATABASE_URL`                                             | prijava `ductura_stg_logs` u `ductus_logs` (interni host)                                                                                                                                                                                                                                                                                                                         |
| `LOGS_READER_DATABASE_URL`                                      | prazno dok vlasnik ne stvori prijavu člana `ductus_logs_reader` (DAN-843-2); bez nje `GET /api/v1/ops/events` daje 503                                                                                                                                                                                                                                                            |
| `LEGAL_DATABASE_URL`                                            | prijava `ductura_stg_legal` u `ductus_legal` (interni host, korak 4); prazno dok pravna baza nije postavljena (postojeća pravna baza postoji, server je još ne koristi)                                                                                                                                                                                                           |
| `OPERATOR_ALLOWED_NETWORKS`                                     | prazno dok vlasnik ne odredi dopuštene adrese/CIDR raspone klijenata; prazno ostavlja operaterski pristup zatvorenim. Nije popis proxyja i ne preuzima vrijednost iz `TRUSTED_PROXIES`.                                                                                                                                                                                           |
| `TRUSTED_PROXIES`                                               | `10.0.0.0/8`, privatna mreža Renderova proxyja ispred usluge                                                                                                                                                                                                                                                                                                                      |
| `DUCTURA_EDGE_IP_KEY`                                           | prazno; vrijednost postavlja samo Daniel, nikad agent (SRV-IP-LANAC)                                                                                                                                                                                                                                                                                                              |
| `DUCTUS_AUTH_PROVIDER`                                          | `fake-oidc` dok vrijedi (b); `aai-eduhr` kad Srce izda testni klijent (STG-AAI)                                                                                                                                                                                                                                                                                                   |
| `OIDC_ISSUER`                                                   | (b): adresa usluge `ductura-fake-oidc-staging` (njezin `ISSUER`, korak 1b), npr. `https://ductura-fake-oidc-staging.onrender.com`; (a): issuer testnog AAI@EduHr klijenta                                                                                                                                                                                                         |
| `OIDC_CLIENT_ID`                                                | (b): `ductura-staging`; (a): ID klijenta kod Srca                                                                                                                                                                                                                                                                                                                                 |
| `OIDC_CLIENT_SECRET`                                            | (b): ista vrijednost kao `FAKE_OIDC_CLIENT_SECRET` (korak 1b); (a): tajna klijenta kod Srca                                                                                                                                                                                                                                                                                       |
| `OIDC_REDIRECT_URI`                                             | `APP_ORIGIN` + `/api/v1/auth/callback`, npr. `https://ductura-staging.vercel.app/api/v1/auth/callback`                                                                                                                                                                                                                                                                            |
| `OIDC_POST_LOGOUT_REDIRECT_URI`                                 | `APP_ORIGIN` + `/`; lažni pružatelj registrira samo tu adresu (`POST_LOGOUT_PATH`, DAN-212). Druga putanja ruši odjavu. `/` na Vercelu još nema stranicu (Otvoreno)                                                                                                                                                                                                               |
| `DUCTURA_PROVISIONING_TOKEN`                                    | nova vrijednost samo za staging, najmanje 32 znaka; nikad produkcijska                                                                                                                                                                                                                                                                                                            |
| `DUCTURA_APS_OPERATOR_LOGIN_URL`                                | prijava operatora u Aplication_server (ARH-S7c): puna https adresa povratne rute u Aplication_frontu, `<adresa stagingeva Aplication_fronta>/administracija/api/v1/prijava/srv/povratak`; http samo na loopbacku, bez vjerodajnica, sidra, `code` i `state`. Prazno ili neispravno: `GET /api/v1/ops/aps-prijava` odgovara 404                                                    |
| `DUCTURA_OPERATOR_EXCHANGE_TOKEN`                               | nova vrijednost samo za staging, ista na stagingevu Aplication_serveru, najmanje 32 znaka, različita od `DUCTURA_PROVISIONING_TOKEN`. Prazno ili neispravno: `POST /internal/v1/operator-prijava/iskoristi` odgovara 404. Kad je bilo koja od ove dvije postavljena, a odbijena, pokretanje zapisuje jedan redak `server.aps_sign_in_refused` s imenom varijable, bez vrijednosti |
| `EVIDENCE_STORAGE_DOMAINS`                                      | postavljeno (`/ready` 26. 12. 2026.: `storage: ok`); oblik je opisan ispod tablice. Dok je prazno, commit rada odgovara 503 `storage`                                                                                                                                                                                                                                             |
| `EVIDENCE_S3_PROD_KEY_ID`, `EVIDENCE_S3_PROD_SECRET`            | ključ domene pohrane; imena varijabli određuje `EVIDENCE_STORAGE_DOMAINS`, a dok je on prazan, prazne su i one                                                                                                                                                                                                                                                                    |
| `SENTRY_DSN`                                                    | neobavezno: https DSN računa GlitchTip EU ili Sentry; prazno: ništa se ne šalje ([nadzor](pogon/nadzor.md))                                                                                                                                                                                                                                                                       |
| `DUCTUS_KMS_PROVIDER`, `DUCTUS_KMS_KEY_ID`, `DUCTUS_KMS_REGION` | sve tri ili nijedna (`server/settings/kms.ts`). Staging: `aws`, puni ARN Ed25519 ključa s aliasom `ductura-staging-signing` i `eu-north-1`. U `eu-central-1` pravilo organizacije AWS računa ne dopušta stvaranje ključa. Bez njih `/ready` javlja `signing: nedostupno`, a commit rada 503 `signing`                                                                             |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`                    | pristupni ključ IAM korisnika `ductura-staging-signer`, koji smije samo `kms:Sign`, `kms:Verify`, `kms:GetPublicKey` i `kms:DescribeKey` na tom ključu; nikad administratorski ključ                                                                                                                                                                                              |

`NODE_ENV`, `DUCTURA_MODE`, `DUCTUS_DEV_SIGNING_KEY_FILE`, `HOST` i `PORT` se ne upisuju: neodređen `NODE_ENV` je produkcija, a `PORT` postavlja Render.

O vrijednostima:

- **`APP_ORIGIN`**: provjera podrijetla uspoređuje zaglavlje `Origin` preglednika s njim. Preglednik vidi samo Vercel adresu (API ide kroz prosljeđivanje), pa je to adresa fronta, ne adresa Render usluge. Adresa pregleda (`*-git-*.vercel.app`) nije `APP_ORIGIN`: prijava radi samo na stalnoj adresi.
- **`TRUSTED_PROXIES`**: ispred procesa je Renderov proxy na privatnoj adresi, a ispred njega Vercel, čije adrese nisu stalne i ne smiju se navesti. Server zato kao adresu klijenta vidi izlaznu adresu Vercela; ograničenja po adresi na stagingu su grublja nego u produkciji. Raspon se ne smije proširiti preko `/8` (server ga odbija).
  `TRUSTED_PROXIES` smije sadržavati samo vlastite izlazne adrese skoka ispred procesa (adrese s kojih se taj proxy stvarno spaja na server), nikad cijele raspone platforme (npr. objavljene raspone Vercela ili zajedničke raspone Rendera). Svatko tko dijeli platformu s tim rasponom mogao bi inače poslati vlastiti `X-Forwarded-For` i lažirati adresu klijenta.
- **`DUCTURA_EDGE_IP_KEY`** (SRV-IP-LANAC): jedan ili dva ključa odvojena zarezom, svaki tekst od najmanje 32 bajta (UTF-8, ne dekodira se; drugi služi za rotaciju; isti ključ ima web poslužitelj, koji potpisuje prvim). Kad je postavljen, server adresu klijenta uzima iz zaglavlja `x-ductura-client-ip` koje web poslužitelj potpisuje HMAC-om (`x-ductura-client-ip-sig`, `x-ductura-client-ip-ts`), ako je potpis valjan, vrijeme unutar ±60 s i adresa kanonska; inače vrijedi `TRUSTED_PROXIES` kao i prije. Ključ nije postavljen ni u jednom okruženju; postavlja ga samo Daniel. Neispravna vrijednost zaustavlja pokretanje. Opis: [server/traffic/README.md](../server/traffic/README.md).
- **`EVIDENCE_STORAGE_DOMAINS`**: vrijednost je JSON `{"requestTimeoutMs": ..., "domains": [{"label", "institutionId", "endpoint" (https), "region", "bucket", "accessKeyIdVar", "secretAccessKeyVar", "capability"}]}`, a ključeve dodaješ kao `EVIDENCE_S3_*` ([DEPLOY.md](DEPLOY.md)). Ne upisuje se prije uspješnog ugovornog testa (niže).

### Ugovorni test pohrane protiv stvarnog dobavljača

`tests/db/ductus/s3-evidence-payload-store.integration.test.ts` po defaultu radi protiv lokalnog rustfs-a (loopback, bez ikakvih varijabli). Isti test se bez izmjene koda pokreće protiv stvarnog S3-a opcionalnim varijablama:

| Varijabla                                  | Značenje                                                                                      |
| ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `S3_ENDPOINT`                              | https adresa dobavljača (npr. regionalni S3 endpoint)                                         |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | ključ s pravom samo `GetObject`, `HeadObject`, `PutObject` na tom bucketu                     |
| `S3_REGION`                                | region bucketa (default `us-east-1`)                                                          |
| `S3_BUCKET`                                | ime postojećeg bucketa (default `ductus-evidence-contract`)                                   |
| `S3_CONTRACT_CREATE_BUCKET`                | `0`: bucket već postoji, test ne šalje `PUT /bucket` (obavezno za stvarnog dobavljača)        |
| `S3_CONTRACT_PROVIDER`                     | oznaka dobavljača u capability (default `rustfs-local`)                                       |
| `S3_CONTRACT_VERIFIED_ON`                  | datum `YYYY-MM-DD`; ako nije zadan a zadan je `S3_CONTRACT_PROVIDER`, uzima se današnji (UTC) |

Bucket mora postojati prije pokretanja. Test na stvarnom endpointu samo čita i piše objekte (`GET`/`HEAD`/`PUT`) pod jedinstvenim paketom `contract-<vrijeme>-<nasumično>-…`, ništa ne briše i ne piše identity label; objekti ostaju, pa bucket mora imati lifecycle pravilo ili ih vlasnik čisti sam. Pokretanje: `pnpm exec vitest run --project database --maxWorkers=2 tests/db/ductus/s3-evidence-payload-store.integration.test.ts` s gornjim varijablama u okolini.

Nakon uspjeha capability (`provider`, `endpoint`, `conditionalWrite`, `checksumEcho`, `verifiedOn`, `contractTest`) upisuje se u `EVIDENCE_STORAGE_DOMAINS` uz domenu tog bucketa; bez uspješnog pokretanja protiv tog dobavljača capability se ne upisuje.

### Prelazak na AAI@EduHr (a)

Kad Srce izda testni klijent (STG-AAI), na **ductura-institution-server-staging → Environment** mijenjaju se samo `DUCTUS_AUTH_PROVIDER` = `aai-eduhr` i varijable `OIDC_*` (`OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, te `OIDC_REDIRECT_URI` i `OIDC_POST_LOGOUT_REDIRECT_URI` ako Srce registrira druge adrese na istom `APP_ORIGIN`), zatim **Manual Deploy**. Kod, slika i ostale varijable se ne mijenjaju. Uslugu `ductura-fake-oidc-staging` tada u Renderu zaustaviš (**Suspend**); `DUCTURA_DEPLOYMENT` servera ostaje `staging`.

Seed (korak 6) veže demo ustanove uz issuer lažnog pružatelja (`identity.institution_issuer`), a korisnici koji su se prijavili lažnim pružateljem nose taj issuer. Ti redci ostaju u bazi i nakon prelaska: prije ili uz prelazak ukloni ih ili zamijeni retcima testnog AAI@EduHr issuera (zaseban zadatak trake S-B, ne ručni SQL na produkciji). Dok postoje, usluga `ductura-fake-oidc-staging` ostaje **suspendirana, ne obrisana**, da njezina javna adresa (`*.onrender.com`) ne pripadne nekom drugom dok je baza stagea još vezana uz nju.

### 5b. Premještaj računa `demo-student-2` (samo postojeće baze)

Stariji seedovi imali su `demo-student-2` u `demo-fakultet` (Marko Ljubić). Sada je to `demo-student-12`, a `demo-student-2` je studentica FSB-a (`fsb.demo.ductus.test`). Na bazi koja već ima stari redak `open_session` za `demo-student-2` vraća ZD403 (račun je u drugoj ustanovi) i korak 6d pada, a ponovni korak 6 ne nalazi `demo-student-12`. Zato **prije koraka 6 (i ponovljenog 6) i 6d** jednom pokreni korak ispod. **Pokreni ga PRIJE ponovnog deploya usluge `ductura-fake-oidc-staging`:** nakon deploya lažni pružatelj izdaje `demo-student-2` kao studenticu FSB-a, a 5b tada preskoči redak (nema što premjestiti pod starim issuerom/ustanovom) pa 6d kasnije pada s ZD403. Siguran je za ponavljanje: mijenja samo redak kojem se poklapaju issuer, subjekt `demo-student-2` i ustanova `demo-fakultet`, i samo dok `demo-student-12` ne postoji; otvorene sesije tog računa zatvara. Na svježoj bazi ne mijenja ništa. `GRANT` i `REVOKE` su zasebne naredbe izvan transakcije koja radi `UPDATE`: **`REVOKE` pokreni uvijek, i kad `UPDATE` padne** (zato je zadnja naredba odvojena `;` a ne `&&`; ako pad prekine ljusku, pokreni je ručno). `UPDATE` ide u jednoj transakciji (`-1`, `ON_ERROR_STOP`), pa pri padu ne ostaje napola promijenjen redak.

```sh
export STG_OIDC_ISSUER='https://...'
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "GRANT ductus_identity TO CURRENT_USER WITH INHERIT FALSE, SET TRUE"
PGOPTIONS='-c role=ductus_identity' psql "$STG_MAIN_OWNER_URL" -1 -v ON_ERROR_STOP=1 -q -v issuer="$STG_OIDC_ISSUER" <<'SQL'
WITH moved AS (
  UPDATE identity.user_account u
     SET oidc_subject = 'demo-student-12',
         hr_edu_person_unique_id = 'demo-student-12@demo.ductus.test'
    FROM identity.institution i
   WHERE i.id = u.institution_id AND i.slug = 'demo-fakultet'
     AND u.oidc_issuer = :'issuer' AND u.oidc_subject = 'demo-student-2'
     AND NOT EXISTS (SELECT 1 FROM identity.user_account x
                      WHERE x.oidc_issuer = u.oidc_issuer AND x.oidc_subject = 'demo-student-12'
                        AND x.institution_id = u.institution_id)
  RETURNING u.id)
UPDATE identity.session s SET closed_at = now(), close_reason = 'logout'
  FROM moved WHERE s.user_id = moved.id AND s.closed_at IS NULL;
SQL
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -c "REVOKE ductus_identity FROM CURRENT_USER"
```

Lokalno isto vrijedi za bazu iz starog seeda (issuer `http://localhost:8090`), ili je dovoljno `pnpm db:reset`.

### 6. Izmišljeni podaci (seed)

Seed su samo izmišljene ustanove, osobe, kolegiji i tekstovi iz `db/main/local/seed.sql` (računi `demo-*` lažnog pružatelja). Ide samo u staging, nikad u produkciju, i samo dok je prijava (b) lažna: pruža issuer lažnog pružatelja.

`seed.sql` lokalno radi kao superuser. Na stagingu vlasnik baze za trajanje seeda dobiva SET nad četiri vlasničke i aplikacijske uloge i radi sa zadanom ulogom `ductus_identity`; nakon seeda ih vraća. Prvog administratora ustanove (`institution.appoint_institution_admin`) smije upisati samo uloga koju politika revizijskog traga ne veže (prisilni RLS na `audit.teacher_role_event`), dakle samo uloga s `BYPASSRLS`.

**Ako je u koraku 3 `rolbypassrls` = `t`**:

```sh
export STG_OIDC_ISSUER='https://...'   # isti issuer kao OIDC_ISSUER u koraku 5
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "GRANT ductus_identity, ductus_evidence TO CURRENT_USER WITH INHERIT TRUE, SET TRUE" \
  -c "GRANT ductus_auth, ductus_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE"
sed -e '/^\\set ON_ERROR_STOP on$/,/^\\endif$/d' db/main/local/seed.sql \
  | perl -0pe 's{\x27http://localhost:8090\x27}{\x27$ENV{STG_OIDC_ISSUER}\x27}g or die "issuer not found\n"' \
  | psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "REVOKE ductus_identity, ductus_evidence, ductus_auth, ductus_app FROM CURRENT_USER"
```

`sed` skida psql zaštitu „samo lokalni socket”, a `perl` zamjenjuje lokalni issuer (`http://localhost:8090`) issuerom stagea na svim mjestima i staje ako ga ne nađe nijednom (broj mjesta raste sa seedom; 29. 11. ih je pet). Drugo pokretanje ne dodaje ništa. `REVOKE` pokreni i kad seed padne.

**Ako je `rolbypassrls` = `f`** (vjerojatno na Renderu): administrator se ne može upisati, a cijeli demo blok seeda je jedna transakcija, pa pada zajedno s njim. Tada idu samo ustanove i issuer (prvi dio seeda), a za evidencijsku domenu uloga se mijenja jer `ductus_evidence` ne čita `identity`:

```sh
export STG_OIDC_ISSUER='https://...'
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "GRANT ductus_identity, ductus_evidence TO CURRENT_USER WITH INHERIT FALSE, SET TRUE"
sed -e '/^\\set ON_ERROR_STOP on$/,/^\\endif$/d' -e '/^DO \$demo\$$/,$d' db/main/local/seed.sql \
  | perl -0pe '
      s{INSERT INTO evidence\.domain .*?;\n}{SELECT id AS stg_institution FROM identity.institution WHERE slug = \x27demo-fakultet\x27 \\gset\nSET ROLE ductus_evidence;\nINSERT INTO evidence.domain (institution_id, region)\nSELECT :\x27stg_institution\x27, \x27local\x27\n WHERE NOT EXISTS (SELECT 1 FROM evidence.domain WHERE institution_id = :\x27stg_institution\x27);\nRESET ROLE;\n}s or die "evidence.domain not found\n";
      s{\x27http://localhost:8090\x27}{\x27$ENV{STG_OIDC_ISSUER}\x27}g == 1 or die "issuer not found\n";' \
  | PGOPTIONS='-c role=ductus_identity' psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -c "REVOKE ductus_identity, ductus_evidence FROM CURRENT_USER"
```

Prijava tada radi za sve `demo-*` račune lažnog pružatelja (korisnik nastaje pri prvoj prijavi), ali još nema administratora, potvrđenih nastavnika, kolegija ni zadataka. Njih daje demo blok seeda (od `DO $demo$` do kraja datoteke), pušten u **jednoj transakciji** s privremenim pravilom koje ulozi `ductus_identity` dopušta upis potvrde administratora u revizijski trag. Pravilo se briše prije `COMMIT`, pa ga nijedna druga sesija ne vidi; ako bilo što padne, vraća se sve, i pravilo i podaci.

Na `main` seed u demo bloku ima provjeru da rad `demo-student` počinje od v4 revizije 0 (F4-V18-22-R10-SEED) i ona čita `evidence.document_checkpoint`, što uloga `ductus_identity` ne smije (`permission denied for schema evidence`, provjereno 7. 12. 2026.). To je samo provjera, ne upis, pa je naredba niže skida (`perl` staje ako je ne nađe); izmjena `seed.sql` je prijavljena orkestratoru jer datoteka nije u ovoj traci.

```sh
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "GRANT ductus_identity, ductus_evidence, ductus_auth, ductus_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE"
{
  echo "CREATE POLICY stg_seed_admin ON audit.teacher_role_event AS PERMISSIVE FOR INSERT TO ductus_identity WITH CHECK (role = 'admin');"
  sed -n '/^DO \$demo\$$/,$p' db/main/local/seed.sql \
    | perl -0pe 's{\x27http://localhost:8090\x27}{\x27$ENV{STG_OIDC_ISSUER}\x27}g or die "issuer not found\n";
                 s{  IF NOT EXISTS \(SELECT 1 FROM evidence\.document_checkpoint c.*?  END IF;\n}{}s or die "v4 check not found\n"'
  echo "RESET ROLE;"
  echo "DROP POLICY stg_seed_admin ON audit.teacher_role_event;"
} | PGOPTIONS='-c role=ductus_identity' psql "$STG_MAIN_OWNER_URL" -1 -v ON_ERROR_STOP=1 -q
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "REVOKE ductus_identity, ductus_evidence, ductus_auth, ductus_app FROM CURRENT_USER"
```

`ductus_identity` mora biti zadana uloga sesije (`PGOPTIONS`), ne `SET ROLE`: demo blok sam radi `RESET ROLE`, a pravilo i upis administratora trebaju upravo tu ulogu (vlasnika tablice). `RESET ROLE` prije `DROP POLICY` vraća ulogu koju je zadnji blok ostavio sa `SET LOCAL ROLE`. Poslije provjeri da tablica nosi samo svoje pravilo i prisilni RLS:

```sh
psql "$STG_MAIN_OWNER_URL" -At -c "SELECT string_agg(polname, ',') FROM pg_policy WHERE polrelid = 'audit.teacher_role_event'::regclass" \
  -c "SELECT relforcerowsecurity FROM pg_class WHERE oid = 'audit.teacher_role_event'::regclass"
# očekivano: teacher_role_event_owner i t
```

Drugo pokretanje ne dodaje ništa (blokovi provjeravaju postojeće retke). `REVOKE` pokreni i kad seed padne. Postupak je 7. 12. 2026. dvaput prošao na `main` @ `d74694ad` (vlasnik bez superusera, PostgreSQL 16).

### 6b. Ključ potpisa u registru

Server potpisuje potvrdu KMS-om, a zatim je provjerava ključem iz registra (`evidence.signing_key`) evidencijske domene ustanove. Bez upisanog ključa `POST /api/v1/evidence/open` vraća prazan `receiptKeys`, a `POST /api/v1/evidence/commit` odgovara 503 `signing` iako `/ready` javlja `signing: ok`. Postupak (čitanje javnog ključa KMS-a `aws kms get-public-key` i upis jednog retka u `evidence.signing_key`) je jednokratan i na stagingu je izvršen 29. 11. 2026.; ključ u registru ostaje kroz prijelaz na `main`, pa ga ne treba ponavljati dok se KMS ključ ne zamijeni. Cjelovite naredbe su u `docs/STAGING.md` na grani `migracija/kopija-ductus-backend` (odjeljak 6b); na `main` ih nije prenio nitko jer su izvan trake ovog zadatka.

**Administrator ustanove na stagingu je `demo-operater`.** Seed ga uz račun simulatora `sim:nastavnik:demo-admin@demo.ductus.test` (koji staging pružatelj namjerno odbija, STG-OIDC) postavlja za drugog administratora `demo-fakultet`, pa se na stagingu prijavljuje s ulogom `institution_admin`. Mrežni inženjer je zaseban račun `demo-mrezni-inzenjer` (gumb „Demo mrežni inženjer”): imenuje ga administrator, nije administrator i vidi samo ID-jeve i tehničke podatke, bez imena. Nastavnik je `demo-teacher`, studentica `demo-student`.

**Operater platforme na lokalnom stogu je `demo-operater`** (SEED-DEMO-OPERATER-SRV, demo 14. 12. 2026.). Zadnji blok seeda (`DO $operater$`) upisuje njegov redak u `identity.platform_operator`, i to samo kad seed radi kao superuser (`pnpm db:seed`, `pnpm lokalno`): tu tablicu smije pisati samo vlasnik platforme izvan aplikacije (migracija `20261221460000`). Zatim `demo-operater` pod vlastitom sesijom, kroz funkciju proizvoda `app.operator_infrastructure_grant` i sa zapisom u `audit.infrastructure_permission_event`, daje dopuštenje infrastruktura računu `demo-mrezni-inzenjer`. Vlastitom računu operater ga ne smije dati (ZD409, migracija `20261221910000`), pa pregled infrastrukture (`/api/v1/infrastructure/*`) otvara `demo-mrezni-inzenjer`, a provjere operatera u bazi (npr. nositelji i dnevnik dopuštenja, `app.operator_*`) `demo-operater`. Drugo pokretanje dodaje samo jednu zatvorenu sesiju.

Na stagingu (korak 6, vlasnik bez superusera, zadana uloga `ductus_identity`) blok ne upisuje ništa i javlja `NOTICE: demo operator skipped`; ostatak seeda prolazi kao prije. Staging zato i dalje nema operatera ni nositelja dopuštenja infrastruktura (pod „Otvoreno”).

### 6c. Bogati demo za prezentaciju (DEMO-BOGATO)

`db/main/local/demo-bogato.sql` dodaje u `demo-fakultet` izmišljene podatke za prezentaciju: 16 kolegija (po četiri nositelja `demo-teacher`, `demo-teacher-2`, `demo-profesor`, `demo-docentica`; `demo-asistentica` asistira u tri), šest studenata s prijavom u svih 16 kolegija (`demo-student`, `demo-student-12`, `demo-student-8` do `demo-student-11`), 80 studenata bez prijave (`demo-popis-01` do `-80`, nema ih u lažnom pružatelju), veliki kolegij „Uvod u gradske studije” s 86 studenata u četiri grupe s po jednim nastavnikom, 17 zadataka s rokovima, četiri ispitna roka, 11 mentorstava četiri mentora, dva otvorena zahtjeva te teme, povjerenstva i faze završnih i diplomskih radova. Administrator objavljuje i pravilo fakulteta za seminarski rad (vrstu demo zadatka iz seeda: potiče se, lektura i pretraga literature, osnovna evidencija, bez uvoza; svi demo seminarski radovi su u tim granicama), ako to pravilo još nije objavljeno (QA-DEMO-CISTO). Ide **nakon** koraka 6 (traži administratora `demo-operater` i pravila završnih radova iz seeda), samo u staging, nikad u produkciju.

Svaki redak upisuje funkcija aplikacije pod sesijom izmišljenog računa, pa ne treba `BYPASSRLS` ni privremeno pravilo kao demo blok seeda: vlasnik baze bez superusera radi kao u koraku 6, sa zadanom ulogom `ductus_identity`.

```sh
export STG_OIDC_ISSUER='https://...'   # isti issuer kao u koraku 6
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "GRANT ductus_identity, ductus_evidence, ductus_auth, ductus_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE"
{
  sed -e '/^\\set ON_ERROR_STOP on$/,/^\\endif$/d' db/main/local/demo-bogato.sql \
    | perl -0pe 's{\x27http://localhost:8090\x27}{\x27$ENV{STG_OIDC_ISSUER}\x27}g == 1 or die "issuer not found\n"'
  echo "RESET ROLE;"
} | PGOPTIONS='-c role=ductus_identity' psql "$STG_MAIN_OWNER_URL" -1 -v ON_ERROR_STOP=1 -q
```

Drugo pokretanje dodaje samo 92 zatvorene sesije (koraci provjeravaju postojeće retke). Ako naredba padne, zbog `-1` se ne upisuje ništa. Provjera brojki ide **prije** `REVOKE`, jer bez dodijeljenih uloga vlasnik ne smije postaviti ulogu `ductus_identity`:

```sh
PGOPTIONS='-c role=ductus_identity' psql "$STG_MAIN_OWNER_URL" -At -c "
WITH f AS (SELECT id FROM identity.institution WHERE slug = 'demo-fakultet'),
c AS (SELECT DISTINCT course_id AS id FROM institution.assignment WHERE request_id::text LIKE 'b09a0000-%')
SELECT (SELECT count(*) FROM c) AS kolegiji,
       (SELECT count(*) FROM identity.user_account u, f WHERE u.institution_id = f.id AND u.oidc_subject LIKE 'demo-popis-%') AS popis,
       (SELECT count(*) FROM institution.seminar_group g WHERE g.course_id IN (SELECT id FROM c)) AS grupe,
       (SELECT count(*) FROM institution.mentorship m, f WHERE m.institution_id = f.id AND m.ended_at IS NULL) AS mentorstva,
       (SELECT count(*) FROM institution.faculty_exam_term t, f WHERE t.institution_id = f.id) AS rokovi"
# očekivano nakon seeda i 6c: 16|80|4|13|4 (mentorstva: 11 iz 6c i 2 iz seeda)
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "REVOKE ductus_identity, ductus_evidence, ductus_auth, ductus_app FROM CURRENT_USER"
```

`REVOKE` pokreni i kad naredba ili provjera padne. Postupak je 9. 12. 2026. dvaput prošao lokalno (PostgreSQL 17, superuser), a na svježoj bazi nakon seeda prvi put kao vlasnik bez superusera i bez `BYPASSRLS` sa zadanom ulogom `ductus_identity` (naredba gore, provjera 16|80|4|13|4). Novi računi (`demo-profesor`, `demo-docentica`, `demo-asistentica`, `demo-student-8` do `-11`) prijavljuju se na stagingu tek kad se `ductura-fake-oidc-staging` ponovno objavi s novim `packages/test-fakes/oidc/accounts.ts`; podaci u bazi ne ovise o tome.

### 6d. FSB demo za studenticu 2 (DEMO-FSB)

`db/main/local/demo-fsb.sql` dodaje treću izmišljenu ustanovu `fsb` (Fakultet strojarstva i brodogradnje, Sveučilište u Zagrebu, `aai_home_org` `fsb.demo.ductus.test`) s administraticom `demo-fsb-admin`, nastavnicima `demo-fsb-nastavnik`, `demo-fsb-nastavnica` i `demo-fsb-docent`, šest kolegija (Nauka o čvrstoći, Termodinamika, Mehanika fluida, Elementi konstrukcija, Tehnologija materijala, Brodske konstrukcije) sa zadacima i rokovima, ispitnim rokovima te mentorstvom završnog rada za `demo-student-2` (Marta Kotlić). Ustanova proizlazi iz matične organizacije računa u lažnom pružatelju (`fsb.demo.ductus.test`), ne iz koda. Ide nakon koraka 6, samo u staging. Staging pružatelj `ductura-fake-oidc-staging` treba ponovno objaviti s novim `accounts.ts`. Datoteka sadrži issuer dvaput, pa je provjera zamjene `== 2`:

```sh
export STG_OIDC_ISSUER='https://...'
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "GRANT ductus_identity, ductus_evidence, ductus_auth, ductus_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE"
{
  echo "CREATE POLICY stg_seed_admin ON audit.teacher_role_event AS PERMISSIVE FOR INSERT TO ductus_identity WITH CHECK (role = 'admin');"
  sed -e '/^\\set ON_ERROR_STOP on$/,/^\\endif$/d' db/main/local/demo-fsb.sql \
    | perl -0pe '
        s{INSERT INTO evidence\.domain .*?;\n}{SELECT id AS stg_institution FROM identity.institution WHERE slug = \x27fsb\x27 \\gset\nSET ROLE ductus_evidence;\nINSERT INTO evidence.domain (institution_id, region)\nSELECT :\x27stg_institution\x27, \x27local\x27\n WHERE NOT EXISTS (SELECT 1 FROM evidence.domain WHERE institution_id = :\x27stg_institution\x27);\nRESET ROLE;\n}s or die "evidence.domain not found\n";
        s{\x27http://localhost:8090\x27}{\x27$ENV{STG_OIDC_ISSUER}\x27}g == 2 or die "issuer count\n";'
  echo "RESET ROLE;"
  echo "DROP POLICY stg_seed_admin ON audit.teacher_role_event;"
} | PGOPTIONS='-c role=ductus_identity' psql "$STG_MAIN_OWNER_URL" -1 -v ON_ERROR_STOP=1 -q
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "REVOKE ductus_identity, ductus_evidence, ductus_auth, ductus_app FROM CURRENT_USER"
```

Pravilo `stg_seed_admin` i `evidence.domain` kroz `ductus_evidence` i `\gset` rade kao u koraku 6 za vlasnika s `rolbypassrls = f` (Render): administratoricu `demo-fsb-admin` smije upisati samo uloga s `BYPASSRLS` ili to privremeno pravilo, a `ductus_evidence` ne čita `identity`. Sve je u jednoj transakciji (`-1`), pa pad vraća i pravilo. `REVOKE` pokreni i kad naredba padne.

Uloge se dodjeljuju i oduzimaju kao u koraku 6c. Račun `demo-student-2` više nije u `demo-fakultet`: njegovo mjesto tamo zauzima `demo-student-12` (Marko Ljubić).

### 7. Provjera

1. U Renderu **Manual Deploy** zadnjeg commita grane. Log ne smije sadržavati `.env*` u kontekstu gradnje ([DEPLOY.md](DEPLOY.md)).
2. `GET <adresa usluge>/api/v1/health` i `GET <APP_ORIGIN>/api/v1/health` vraćaju 200.
3. `<APP_ORIGIN>/aplikacija` otvara prijavu; u staging načinu svaki odgovor nosi oznaku stagea (STG-PRIJAVA), a stranica „Demo prijava” na adresi `ductura-fake-oidc-staging` zaglavlje `X-Ductura-Deployment: staging`.
4. Prijava kao `demo-student` vodi natrag na `/aplikacija`, odjava na `/`.

Prije demoa i na dan objave prođi popis iz [DEMO-PROVJERA.md](DEMO-PROVJERA.md): zdravlje, prijava po ulogama, predaja, odjava i redoslijed ponovnog seeda.

### 8. Ključevi sigurnosne kopije: dva primatelja

Odluka POGON-KLJUC-ODLUKA (10. 12. 2026.): kopija iz `pnpm backup:create` šifrira se za dva `age` primatelja, Danielov ključ i ključ za hitne slučajeve. Oba javna ključa idu u istu varijablu, odvojena zarezom (razmaci oko zareza su dopušteni):

```
DUCTURA_BACKUP_AGE_RECIPIENT=age1…(Daniel),age1…(hitni slučaj)
```

- Svaki ključ mora biti oblika `age1…`. Prazan unos (npr. zarez na kraju), neispravan ključ ili isti ključ dvaput odbijaju kopiju (`recipient_invalid`, izlaz 2) prije nego što se išta pokrene ili napiše. Kopija se nikad ne radi samo za dio ključeva.
- Kopija se vraća sa **svakim** od dva privatna ključa zasebno (`DUCTURA_BACKUP_AGE_IDENTITY_FILE` na jedan od njih, [pogon/backup.md](pogon/backup.md)). Privatni ključevi nikad nisu na serveru ni u repou; čuvaju se odvojeno, svaki kod svog nositelja.
- `pnpm release:migrate` dijeli istu varijablu, ali zasad prima samo jedan ključ: s popisom stane u preflightu (`recipient_invalid`, izlaz 2, ništa nije promijenjeno). Dok to ne riješi zaseban zadatak (pod „Otvoreno”), za `release:migrate` postavi samo jedan ključ.

## Otvoreno

- **Dva primatelja u `release:migrate`** (POGON-BACKUP-DVA-PRIMATELJA): kopija prije migracije (`scripts/operations/release-migrate/`) i dalje šifrira za jedan ključ i odbija popis odvojen zarezom. Preuzimanje `parseAgeRecipients` i `backupEncryptor` iz `scripts/operations/backup` je zaseban zadatak; `docs/pogon/backup.md` i `docs/OPERATIONS.md` opisuju jedan ključ dok se ne usklade.
- **Postojeća pravna baza na stagingu** (B0.1, PROD-PRAVNA-MIGR): baza postavljena jednokratnim `scripts/staging/pravna-baza.sh` (grana `migracija/kopija-ductus-backend`) ne može primiti novu pravnu migraciju, jer vlasnik nije član `ductus_legal_migrator` i nema ADMIN nad njim. Za novu pravnu migraciju na stagingu pravnu bazu treba postaviti iznova standardnim postupkom iz koraka 4; uklanjanje starih pravnih uloga bez superusera traži vlasnikovu odluku (npr. nova instanca). Produkcija kreće odmah sa standardnim postupkom.
- **Prvi administrator ustanove bez superusera** (B0.1): `appoint_institution_admin` radi samo za ulogu s `BYPASSRLS`. Vlasnik na Renderu ima `rolbypassrls = f`; staging seed to rješava privremenim pravilom u jednoj transakciji (korak 6). Za produkciju način postavljanja prvog administratora i dalje traži vlasnikovu odluku.
- **Operater platforme na stagingu** (SEED-DEMO-OPERATER-SRV): redak u `identity.platform_operator` piše samo superuser, a vlasnik baze na Renderu to nije, pa seed na stagingu ne postavlja operatera ni dopuštenje infrastruktura. Kako i tko ga upisuje na stagingu odlučuje vlasnik; ponovni seed stagingova samo uz Daniela.
- **Uključivanje operaterskih putanja na pravom serveru:** `server/server.ts` priključuje stvarni izvor članstva i drugog faktora kroz `createOperatorPolicyFor` samo uz izričit neprazan `OPERATOR_ALLOWED_NETWORKS`. `/api/v1/ops/*` traži dopuštenu klijentsku adresu, živu sesiju, važeći redak `identity.platform_operator` i potvrdu WebAuthna za upravo tu sesiju, staru najviše 15 minuta i najdulje do isteka sesije. Prazna ili nepostavljena varijabla ostavlja putanje zatvorenima; nevaljana zaustavlja pokretanje. Obične aplikacijske putanje ne ovise o popisu. Prije uključivanja treba primijeniti migraciju `20261223820000_operator_session_factor.sql`, provjeriti `AUTH_DATABASE_URL`, upisati i provjeriti prvi ključ odabranog računa prije vlasnikove dodjele operaterskog članstva te odrediti dopuštene klijentske mreže i pouzdan izvor njihove adrese. Postojeći API odbija dodatni aktivni ključ; upis ključa za oporavak nije dio ove promjene. Migracija, članstvo i mrežna konfiguracija ovim patchom nisu primijenjeni na staging. [Ugovor](contracts/operator-session-factor.md).
- **Seed `v4` provjera** (DEMO-SRV-MAIN): provjera u demo bloku `db/main/local/seed.sql` čita `evidence.document_checkpoint` i pada za vlasnika bez superusera; korak 6 je zaobilazi izmjenom u cjevovodu. Trajno rješenje je izmjena seeda (zaseban zadatak, datoteka nije u traci ovog zadatka).
- **Slika lažnog pružatelja se ne gradi u CI-ju**: `infra/fake-oidc/Dockerfile` provjeren je samo statički (`dockerfile.test.ts`) i ručnim ponavljanjem koraka; prvi stvarni `docker build` je na Renderu. Prije prvog deploya preporučen je ručni `docker build -f infra/fake-oidc/Dockerfile .`, a poslije zaseban CI korak gradnje bez objave slike.
- **Lažni pružatelj na stagingu** (STG-OIDC): stanje (sesije, kodovi) drži u memoriji, a ključ potpisa stvara pri pokretanju. Svako ponovno pokretanje ili uspavljivanje usluge prekida otvorene prijave kod pružatelja; sesija u Ducturi ostaje, a nova prijava radi odmah. Na besplatnom planu Render uspavljuje uslugu nakon neaktivnosti, pa prva prijava nakon toga čeka buđenje.
- **Dokazi rada na stagingu**: pohrana i potpisnik su priključeni (`/ready` 26. 12. 2026.: `storage: ok`, `signing: ok`). To potvrđuje da su spremni, a ne da spremanje prolazi: `POST /api/v1/evidence/commit` i tokovi A01–A10 na stagingu još nisu zapisani kao provjereni. Dobavljač i regija pohrane ovdje još nisu zapisani.
- **Logiranje upita na Renderu** (B0.1, SRV-WITHACTOR-LOG): Render na instanci drži `log_min_duration_statement=2000` uz `log_parameter_max_length=-1`, obje postavke konteksta superuser. Ulazna naredba withActora radi pod `statement_timeout` od 1 s i baza nikad ne dobiva token, samo njegov SHA-256, pa prag od 2000 ms (`DURATION_FLOOR_MS`) ne može zapisati ulaznu naredbu. `assertNoParameterLogging` (`server/database/log-settings.ts`) zato te postavke propušta, a i dalje odbija svako logiranje koje nije vezano uz trajanje (`log_statement = all`, uzorkovanje, parametri pri grešci, planovi, pgaudit). Prag ispod 2000 ms opet zatvara pristup bazi. Provjera se ne zaobilazi.
- **`/` na Vercelu** nema stranicu: odjava završava na `APP_ORIGIN` + `/` (404 dok front ne doda korijensku stranicu ili preusmjerenje na `/aplikacija`).
- **`TRUSTED_PROXIES`**: raspon `10.0.0.0/8` za Renderov proxy treba potvrditi na prvom deployu i suziti na stvarne izlazne adrese tog proxyja (samo vlastiti skok, ne cijeli raspon platforme).

## Provjera bez Rendera

- `infra/web/render-staging-blueprint.test.ts` provjerava: jednu Docker uslugu produkcijske faze s granom `main`, bez `dockerTarget` i bez automatske objave; da svaka varijabla nosi samo ime (`sync: false`); da su navedene sve varijable `render.yaml` i staging varijabla; da nijedna nije prekidač lokalnog rada ili testova; da su baze u regiji usluge, na glavnoj verziji PostgreSQL-a iz CI-ja, a imena različita od produkcijskih; da produkcijski `render.yaml` ne navodi staging varijablu; da je svaka varijabla opisana u ovom dokumentu; i da je lažni OIDC pružatelj zasebna usluga `ductura-fake-oidc-staging` iz `infra/fake-oidc/Dockerfile` na istoj grani i u istoj regiji, s četiri varijable bez vrijednosti, kojoj produkcijski `render.yaml` ne zna ime.
- `infra/fake-oidc/dockerfile.test.ts` provjerava sliku pružatelja: osnovna slika kao `infra/web/Dockerfile` (digest), fiksan `DUCTURA_DEPLOYMENT=staging`, bez tajni, bez `NODE_ENV` i `.env*`, ovisnosti samo iz lockfilea, korisnik `node`. Pravila staging načina provjeravaju `packages/test-fakes/oidc/staging.test.ts` i `staging.integration.test.ts`.
- Proba pravne baze (7. 12. 2026., PROD-PRAVNA-MIGR, PostgreSQL 16, vlasnik `LOGIN CREATEROLE CREATEDB` bez superusera): `create-database.sql`, `ductus_legal_migrator` sa `createrole_self_grant`, `migrator.sql` i `migrate-locked.ts --database legal` prolaze, i drugo pokretanje; drugi član migratora zaustavlja `migrator.sql`. Isti postupak u transakciji pokriva `tests/db/legal-database.integration.test.ts`, a pravilo članstva `db/legal/tests/000-roles.sql`.
- Proba koraka 3, 4 i 6 (23. 11. 2026., PostgreSQL 16, dva klastera, vlasnik `LOGIN CREATEROLE CREATEDB` bez superusera, kao na Renderu): uloge i sve migracije glavne baze i baze zapisa prolaze, i drugo pokretanje migracija; prijave se spajaju; `db/legal/local/migrator.sql` je tada padao na članstvu u `ductus_legal_migrator` (od PROD-PRAVNA-MIGR prolazi, proba pravne baze u retku iznad); seed prolazi dva puta samo uz `BYPASSRLS`, a bez njega prvi dio prolazi i demo blok pada na `teacher_role_event`; `pnpm build` i `node dist/server.js` s tim prijavama i praznim `LEGAL_DATABASE_URL` i `EVIDENCE_STORAGE_DOMAINS` odgovaraju 200 na `/api/v1/health` i `/api/v1/ready`.
