# Objava: Render

Ovo je produkcija (`render.yaml`, grana `main`). Staging se diže s migracijske grane iz zasebnog Blueprinta `render.staging.yaml`; koraci, vrijednosti i otvorene stavke su u [STAGING.md](STAGING.md).

Institution_server ide na **Render** kao dvije Docker usluge iz iste slike: web usluga (API, `dist/server.js`) i pozadinski worker (`dist/worker.js`). Slika je postojeći `infra/web/Dockerfile` (završna, produkcijska faza). `render.yaml` ga samo koristi. Na Vercelu nije: proces stalno drži veze na tri baze i pozadinske poslove. Baze su na **Neonu** (niže, „Baza na Neonu”).

## Datoteke

- `render.yaml`: Blueprint s web uslugom `ductura-institution-server` (regija frankfurt, `dockerfilePath: ./infra/web/Dockerfile`, kontekst korijen repoa, health check `GET /api/v1/health`), worker uslugom `ductura-institution-worker` (niže, „Worker proces”) i cron jobom kopije. Baza u njemu nema: adrese baza na Neonu upisuju se kao varijable. Plan nije zadan ni za jednu uslugu, pa ga biraš u Renderu.
- `infra/web/Dockerfile` (postojeći, [README](../infra/web/README.md)): korisnik `node`, `HOST=0.0.0.0`, `PORT` zadano 4000. Render postavlja svoj `PORT` pri pokretanju, a server ga slijedi. `HEALTHCHECK` je na `/api/v1/health`. U slici nema tajni ni `NODE_ENV`, a neodređen znači produkcija.
- `infra/web/Dockerfile.dockerignore`: Render gradi s BuildKitom, koji čita `.dockerignore` uz Dockerfile. Provjeri u prvom logu gradnje da `.env*` ne ulazi u kontekst.
- `infra/postgres/Dockerfile` je samo za lokalni rad i CI (pgTAP), ne ide na Render.

## Varijable okoline

Sve su `sync: false`: vrijednosti upisuješ ručno u Renderu, nikad u repo.

| Ime                                                             | Vrijednost                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ORIGIN`                                                    | javno podrijetlo koje vidi preglednik, npr. `https://ductura.org`; provjera podrijetla uspoređuje zaglavlje `Origin` s njim, ne `Host`                                                                                                                                                                                                                          |
| `APP_DATABASE_URL`                                              | prijava uloge web procesa u bazu `ductura`                                                                                                                                                                                                                                                                                                                      |
| `AUTH_DATABASE_URL`                                             | prijava uloge za prijavu (auth) u bazu `ductura`                                                                                                                                                                                                                                                                                                                |
| `LOGS_DATABASE_URL`                                             | prijava u `ductus_logs`                                                                                                                                                                                                                                                                                                                                         |
| `LOGS_READER_DATABASE_URL`                                      | prijava člana `ductus_logs_reader` u `ductus_logs`, samo za operatorsko čitanje (DAN-843-2); bez nje `GET /api/v1/ops/events` daje 503                                                                                                                                                                                                                          |
| `LEGAL_DATABASE_URL`                                            | prijava u `ductus_legal`                                                                                                                                                                                                                                                                                                                                        |
| `TRUSTED_PROXIES`                                               | adrese i CIDR rasponi proxyja ispred servera; bez toga se `X-Forwarded-For` ne čita                                                                                                                                                                                                                                                                             |
| `DUCTURA_EDGE_IP_KEY`                                           | jedan ili dva ključa, tekst od najmanje 32 bajta (zarez za rotaciju) za adresu klijenta koju potpisuje web poslužitelj; bez toga se zaglavlja `x-ductura-client-ip*` ne čitaju (SRV-IP-LANAC)                                                                                                                                                                   |
| `DUCTURA_TOTP_KEY`                                              | 32 bajta u base64 za šifriranje TOTP tajni (drugi faktor nastavnika i administratora); bez toga upis i provjera TOTP-a odgovaraju 503, a neispravna vrijednost zaustavlja pokretanje. Vrijednost postavlja vlasnik, nikad u repou                                                                                                                               |
| `DUCTUS_AUTH_PROVIDER`                                          | `aai-eduhr`; produkcija odbija lažni pružatelj (D-09)                                                                                                                                                                                                                                                                                                           |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`           | podaci registracije kod Srca (AAI@EduHr)                                                                                                                                                                                                                                                                                                                        |
| `OIDC_REDIRECT_URI`                                             | `https://ductura.org/api/v1/auth/callback`                                                                                                                                                                                                                                                                                                                      |
| `OIDC_POST_LOGOUT_REDIRECT_URI`                                 | `https://ductura.org/`                                                                                                                                                                                                                                                                                                                                          |
| `DUCTURA_PROVISIONING_TOKEN`                                    | ista vrijednost kao na Aplication_serveru, najmanje 32 znaka                                                                                                                                                                                                                                                                                                    |
| `DUCTURA_APS_OPERATOR_LOGIN_URL`                                | prijava operatora u Aplication_server (ARH-S7c): puna https adresa povratne rute u Aplication_frontu, `https://ductura.org/administracija/api/v1/prijava/srv/povratak`; http samo na loopbacku, bez vjerodajnica, sidra, `code` i `state`. Prazno ili neispravno: `GET /api/v1/ops/aps-prijava` odgovara 404                                                    |
| `DUCTURA_OPERATOR_EXCHANGE_TOKEN`                               | isto ime i ista vrijednost kao na Aplication_serveru, najmanje 32 znaka, različita od `DUCTURA_PROVISIONING_TOKEN`. Prazno ili neispravno: `POST /internal/v1/operator-prijava/iskoristi` odgovara 404. Kad je bilo koja od ove dvije postavljena, a odbijena, pokretanje zapisuje jedan redak `server.aps_sign_in_refused` s imenom varijable, bez vrijednosti |
| `EVIDENCE_STORAGE_DOMAINS`                                      | JSON domena pohrane; on imenuje varijable `EVIDENCE_S3_*` koje onda dodaješ ručno                                                                                                                                                                                                                                                                               |
| `EVIDENCE_S3_PROD_KEY_ID`, `EVIDENCE_S3_PROD_SECRET`            | pristupni ključ domene pohrane; imena su u `accessKeyIdVar` i `secretAccessKeyVar` unutar `EVIDENCE_STORAGE_DOMAINS` (samo imena `EVIDENCE_S3_*`), druga domena dodaje svoj par                                                                                                                                                                                 |
| `DUCTUS_KMS_PROVIDER`, `DUCTUS_KMS_KEY_ID`, `DUCTUS_KMS_REGION` | potpisni ključ ustanove u KMS-u (D-71): `aws`, puni ARN ključa, regija ključa; sve tri ili nijedna (`server/settings/kms.ts`)                                                                                                                                                                                                                                   |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`                    | ključ IAM korisnika koji smije samo `kms:Sign`, `kms:Verify`, `kms:GetPublicKey` i `kms:DescribeKey` na tom ključu; nikad administratorski                                                                                                                                                                                                                      |
| `SENTRY_DSN`                                                    | neobavezno: https DSN računa GlitchTip EU ili Sentry (`https://ključ@host/projekt`); bez njega server ništa ne šalje ([nadzor](pogon/nadzor.md))                                                                                                                                                                                                                |

`*_DATABASE_URL` su pooled adrese na Neonu s upitom iz odjeljka „Baza na Neonu”. Nikad nisu URL vlasnika koji Neon pokazuje: server traži zasebne uloge s ograničenim pravima (`db/main/local`, `db/logs/local`, `db/legal/local`). Pri pokretanju je obvezan samo `APP_DATABASE_URL`. Bez ostalih se proces diže, ali bez njih ne rade prijava ni potvrđivanje WebAuthna (`AUTH_DATABASE_URL`) ni zapisi.

Pravila koja server provjerava (`server/config`, `server/external/srce-auth/config.ts`):

- `APP_ORIGIN` mora biti samo podrijetlo (`https://host`), bez putanje. Inače server ne kreće.
- U produkciji (`NODE_ENV` nije postavljen) `OIDC_ISSUER`, `OIDC_REDIRECT_URI` i `OIDC_POST_LOGOUT_REDIRECT_URI` moraju biti https URL-ovi javnog hosta. `OIDC_POST_LOGOUT_REDIRECT_URI` mora imati isto podrijetlo kao `OIDC_REDIRECT_URI`, a bez njega je `/` tog podrijetla. `OIDC_ISSUER` je sam issuer, ne adresa `/.well-known/`. Kriva vrijednost ne zaustavlja proces, nego prijava odgovara 503.
- `DUCTUS_AUTH_PROVIDER=fake-oidc` u produkciji se odbija (D-09).

Operaterski pristup uključuje se tek uz migraciju `20261223820000_operator_session_factor.sql`, zasebnu prijavu `ductus_auth` u `AUTH_DATABASE_URL`, izričito odabrane dopuštene klijentske mreže, postojeće članstvo operatera i svježu potvrdu WebAuthna za tu sesiju. Potvrda vrijedi najviše 15 minuta, ograničeno istekom sesije. Prvi ključ registrira se i provjeri prije upisa članstva. Postojeći API ne dopušta dodatni aktivni ključ; upis ključa za oporavak ostaje zaseban postupak. Migracija i auth prijava potrebne su za sve tvrdnje WebAuthna i kada je operaterski pristup zatvoren. [Ugovor i granice](contracts/operator-session-factor.md).

`OPERATOR_ALLOWED_NETWORKS` uspoređuje adresu koju utvrdi postojeći lanac IP provjera; nije zamjena za `TRUSTED_PROXIES` ni `DUCTURA_EDGE_IP_KEY`. Bez pouzdanog izvora adrese preglednika u lancu Vercel → Render može se vidjeti izlazna adresa Vercela. Dopuštene klijentske mreže ne izvode se iz zajedničkih raspona pružatelja i ne dodjeljuju članstvo operatera.

Neobavezne varijable (ne treba ih upisivati):

| Ime                             | Zadano     | Značenje                                                                                                                                                       |
| ------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OIDC_ID_TOKEN_ALG`             | `RS256`    | algoritam potpisa ID tokena (samo asimetrični)                                                                                                                 |
| `OIDC_CLOCK_TOLERANCE_SECONDS`  | `30`       | dopušteni pomak sata, 0 do 120                                                                                                                                 |
| `SHUTDOWN_GRACE_MS`             | `8000`     | rok urednog gašenja, 100 do 30000 ([server/config](../server/config/README.md))                                                                                |
| `METRICS_INTERVAL_MS`           | `60000`    | razmak uzorkovanja metrike, 5000 do 3600000 ([server/settings](../server/settings/README.md))                                                                  |
| `OPERATOR_ALLOWED_NETWORKS`     | prazno     | dopuštene adrese/CIDR rasponi klijenata za `/api/v1/ops/*`, odvojeni zarezom; prazno zatvara operaterski pristup, a nevaljana vrijednost zaustavlja pokretanje |
| `DUCTUS_EVIDENCE_ASYNC_SIGNING` | isključeno | samo `1` uključuje protokol 2 (potpisuje worker); uključi tek kad usluga `ductura-institution-worker` radi i potpisuje                                         |

**Potpis dokaza rada u produkciji još ne radi.** Razvojni potpisnik radi samo uz `NODE_ENV` `development` ili `test`. Inače je potpisnik odbijajući, pa `POST /api/v1/evidence/commit` odgovara 503 `signing` i ništa ne sprema (`server/http/evidence-deps.ts`). Potpisni ključ ustanove u KMS-u (D-71) treba priključiti prije prve objave u kojoj studenti pišu. Isto vrijedi za pohranu: bez `EVIDENCE_STORAGE_DOMAINS` commit daje 503 `storage`.

### Worker proces (zasebna usluga)

Pozadinski poslovi (potpis potvrda, kontrolne točke rekonstrukcije, presude predaja, noćna provjera lanca, dnevna kontrolna točka, izvoz podataka studenta, poslovi čuvanja; `server/worker-main.ts`) rade u zasebnoj Render usluzi `ductura-institution-worker` (`type: worker`, POGON-RENDER-WORKER). Slika je ista kao za web uslugu, a `dockerCommand: node --disallow-code-generation-from-strings dist/worker.js` zamjenjuje samo naredbu slike (`CMD` ostaje web proces). Tako API ne dijeli CPU s pozadinskim poslovima. Web proces nikad ne pokreće worker, a worker ne sluša ni na jednom portu, pa nema health check. Broj istodobnih dretvi PDF uvoza svaki proces računa iz CPU-a svoje usluge: manji od broja dostupnih procesora i CPU kvote cgroup, najmanje 1, najviše 4 ([server/import/pdf](../server/import/pdf/README.md)). Plan worker usluge biraš u Renderu kao i za web uslugu.

Varijable workera, sve `sync: false`, upisuju se samo na worker uslugu. Web usluga nikad ne dobiva `WORKER_DATABASE_URL` ni `RETENTION_DATABASE_URL`, a worker ne dobiva prijave web procesa (`APP_DATABASE_URL`, `AUTH_DATABASE_URL`, `LOGS_DATABASE_URL`, `LEGAL_DATABASE_URL`) ni `OIDC_*`:

| Ime                                                                                                           | Vrijednost                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WORKER_DATABASE_URL`                                                                                         | obvezno: prijava uloge `ductus_worker` u bazu `ductura` (niže, „Što Daniel radi ručno”, korak 1); bez nje worker ne kreće (kod 78)                   |
| `WORKER_EVIDENCE_DOMAIN_ID`                                                                                   | obvezno: uuid domene dokaza čije potvrde ovaj proces potpisuje                                                                                       |
| `APP_ORIGIN`                                                                                                  | isto javno podrijetlo kao na web usluzi; na njega vode PDF potvrde u izvozu podataka studenta                                                        |
| `RETENTION_DATABASE_URL`                                                                                      | neobavezno: prijava člana `ductus_retention`; bez nje poslovi čuvanja ne rade, a worker to javlja pri pokretanju (`worker.retention.not_configured`) |
| `LOGS_READER_DATABASE_URL`                                                                                    | neobavezno: ista prijava čitača kao na web usluzi; bez nje noćna provjera ne čita lanac zapisa                                                       |
| `EVIDENCE_STORAGE_DOMAINS`, `EVIDENCE_S3_PROD_KEY_ID`, `EVIDENCE_S3_PROD_SECRET`                              | iste kao na web usluzi: pohrana dokaza                                                                                                               |
| `DUCTUS_KMS_PROVIDER`, `DUCTUS_KMS_KEY_ID`, `DUCTUS_KMS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | iste kao na web usluzi: potpisni ključ ustanove; sve tri KMS varijable ili nijedna, inače worker ne kreće                                            |
| `WORKER_DAILY_ROOT_ORIGIN`                                                                                    | neobavezno: podrijetlo dnevnika dokaza ustanove; dok nije postavljeno, dnevna kontrolna točka piše `not_configured`                                  |
| `WORKER_ANCHOR_PUBLISH_URL`, `WORKER_ANCHOR_PUBLISH_TOKEN`, `WORKER_ANCHOR_WITNESSES`                         | neobavezno: javno sidro dnevne kontrolne točke (https prefiks, token, JSON svjedoka); dok URL nije postavljen ništa se ne objavljuje                 |

Worker ne šalje greške u nadzor (`SENTRY_DSN` čita samo web proces).

### Noćna kopija (cron job)

Blueprint ima i cron job `ductura-institution-backup` (slika `infra/backup/Dockerfile`, svaku noć u 02:15 UTC). Pokreće `pnpm backup:create` s obaveznim slanjem izvan servera, jer cron job nema trajni disk. Njegove varijable, sve `sync: false`, upisuju se samo na cron job, nikad na web uslugu:

| Ime                                                                                  | Vrijednost                                                                          |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `DUCTURA_BACKUP_AGE_RECIPIENT`                                                       | oba javna ključa `age1…`, odvojena zarezom; privatni ključevi nikad nisu na serveru |
| `DUCTURA_BACKUP_URL_MAIN`, `DUCTURA_BACKUP_URL_LOGS`, `DUCTURA_BACKUP_URL_LEGAL`     | direktna adresa na Neonu, prijava koja smije čitati sve tablice svake baze          |
| `DUCTURA_BACKUP_S3_ENDPOINT`, `DUCTURA_BACKUP_S3_BUCKET`, `DUCTURA_BACKUP_S3_REGION` | bucket u EU                                                                         |
| `DUCTURA_BACKUP_S3_ACCESS_KEY_ID`, `DUCTURA_BACKUP_S3_SECRET_ACCESS_KEY`             | token koji smije čitati i pisati, ne brisati                                        |
| `DUCTURA_BACKUP_S3_PREFIX`                                                           | neobavezno, zadano `ductura`                                                        |
| `DUCTURA_BACKUP_S3_RETENTION_DAYS`                                                   | `off`: stare skupove briše pravilo životnog ciklusa bucketa, ne naredba             |

Postupak i ručni koraci: [pogon/backup.md](pogon/backup.md), „Noćno pokretanje (Render cron job)”.

## Baza na Neonu

Odluka vlasnika 18. 12. 2026.: baze idu na **Neon** (AWS Frankfurt, `aws-eu-central-1`), a API i worker ostaju na Renderu (Frankfurt). `render.yaml` zato nema baza. Uklanjanje baze iz Blueprinta ne briše postojeću Render bazu; ona ostaje za povrat dok je Daniel sam ne obriše.

Sve u ovom odjeljku radi **samo Daniel**: otvaranje računa, lozinke, adrese, prijenos i deploy. Agent ne dobiva nijednu adresu ni lozinku.

### Raspored

| Neon projekt | Baze                      | Zašto                                                                                                                  |
| ------------ | ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| glavni       | `ductura`, `ductus_legal` | pravna baza dijeli uloge klastera s glavnom (`scripts/db/databases.ts`)                                                |
| baza zapisa  | `ductus_logs`             | zaseban poslužitelj kao dosad: kvar ili vraćanje glavne baze ne dira zapise (vraćanje na Neonu vraća sve baze u grani) |

Oba projekta: regija `aws-eu-central-1` (kasnije se ne može promijeniti), PostgreSQL **17** (kao CI i `pg_dump` u slici kopije), **scale to zero isključen** (traži plaćeni plan; inače prvi zahtjev nakon mirovanja čeka buđenje, a worker bazu ionako drži budnom).

### Koja adresa kamo

Neon za svaku bazu daje dvije adrese istog poslužitelja: **pooled** (host sa sufiksom `-pooler`; PgBouncer u transakcijskom načinu) i **direktnu** (isti host bez `-pooler`).

| Varijabla                                                                                                                                              | Adresa                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| `APP_DATABASE_URL`, `AUTH_DATABASE_URL`, `LOGS_DATABASE_URL`, `LOGS_READER_DATABASE_URL`, `LEGAL_DATABASE_URL` (web)                                   | pooled, prijava procesa, **s upitom niže**              |
| `WORKER_DATABASE_URL`, `RETENTION_DATABASE_URL`, `LOGS_READER_DATABASE_URL` (worker)                                                                   | pooled, prijava procesa, **s upitom niže**              |
| `DUCTURA_BACKUP_URL_MAIN`, `DUCTURA_BACKUP_URL_LOGS`, `DUCTURA_BACKUP_URL_LEGAL` (cron job)                                                            | direktna, prijava za kopiju, `?sslmode=require`         |
| `DUCTURA_RELEASE_URL` (`pnpm release:migrate`), `--url` za `migrate-locked.ts`, `PRIJENOS_*_URL`, `DUCTURA_RESTORE_URL` (računalo vlasnika, ne Render) | direktna, vlasnik baze, u upitu samo `?sslmode=require` |

Neon u ponuđenu adresu dodaje i `channel_binding=require`; iz adresa za migracije ga ukloni (alat prima samo `sslmode`).

Oblik adrese za sve pooled varijable, doslovno i s praznim vrijednostima na kraju:

```
postgres://<prijava>:<lozinka>@<endpoint>-pooler.<regija>.aws.neon.tech/<baza>?sslmode=verify-full&statement_timeout=&idle_in_transaction_session_timeout=
```

**Zašto taj upit.** Server svakoj vezi pri spajanju zadaje granice `statement_timeout` (15 s) i `idle_in_transaction_session_timeout` (10 s) kao parametre pokretanja (`appPoolConfig` u `server/database/index.ts`), a PgBouncer takve parametre odbija: `unsupported startup parameter: statement_timeout`. Bez upita **svaki upit pada, a `/api/v1/health` i dalje vraća 200** (`state: degraded`); samo `/api/v1/ready` vraća 503. Prazna vrijednost u adresi uklanja parametar, a `0` ga ne uklanja. Granice se zato postavljaju na prijavu (korak 2), pa vrijede na svakoj vezi poola. Upit bez granica na prijavi ostavlja server bez ijedne granice na bazi.

**Direktna adresa za migracije i kopije nije preporuka nego uvjet.** `pnpm release:migrate` preko poolera prođe, ali njegov sesijski lokot ostane na vezi poola i sljedeće pokretanje odbija s `release_running`. Zato `migrate-locked.ts`, `release:migrate` i `backup:create` odbijaju pooled adresu.

### Što je provjereno za transakcijski način

- Kod servera i sve migracije nemaju `LISTEN`, sesijski `SET`, `set_config(…, false)`, sesijski savjetodavni lokot, `PREPARE`, `WITH HOLD` ni privremenu tablicu izvan transakcije. To drži `scripts/db/session-state.test.ts`. Postavke sesije (`app.session_token_hash`) su lokalne za transakciju, a savjetodavni lokoti rute su `pg_advisory_xact_lock`.
- `withActor` šalje `COMMIT` i `DISCARD ALL` u istom krugu, pa ih PgBouncer izvrši na istoj vezi: stanje jednog zahtjeva ne prelazi na drugi.
- `pg-boss` radi bez `LISTEN/NOTIFY` (ta mogućnost je isključena).
- Poznata razlika: `DISCARD ALL` briše `application_name`, pa se u `pg_stat_activity` na Neonu vidi prijava, a ne ime poola (`ductura-main`).

### Korak 1. Neon

1. Otvori oba projekta s postavkama iz „Raspored” i u svakom izbriši ili ostavi praznu zadanu bazu `neondb`; server je ne koristi.
2. Vlasnička prijava koju Neon napravi (npr. `neondb_owner`) služi samo za korake 2 i 3 i migracije. Nikad ne ide u Render.
3. Kao vlasnik, na direktnoj adresi `…/neondb?sslmode=require`: `CREATE DATABASE ductura;` u glavnom projektu i `CREATE DATABASE ductus_logs;` u projektu zapisa.
4. Provjeri postavke zapisivanja; server odbija bazu koja bi u zapis upisala parametre upita (`server/database/log-settings.ts`):

   ```sql
   SELECT name, setting FROM pg_settings WHERE name IN
     ('log_statement', 'log_min_duration_statement', 'log_parameter_max_length', 'log_parameter_max_length_on_error');
   ```

   `log_parameter_max_length_on_error` mora biti `0`, `log_statement` ne smije biti `all`, a `log_min_duration_statement` je `-1` ili najmanje `2000`. Ako nije tako, stani i javi u Owner queue.

### Korak 2. Uloge, migracije i prijave

Isti postupak kao na stagingu ([STAGING.md](STAGING.md), koraci 3 i 4: `ductus_migrator`, `migrator.sql`, `migrate-locked.ts`, zatim baza zapisa i pravna baza), s **direktnim** adresama vlasnika na Neonu umjesto Renderovih. Repo mora biti na commitu koji se objavljuje, a kod prijenosa podataka na commitu čije su migracije već na izvoru.

Prijave se razlikuju od staginga u tri stvari: worker ima svoje, svaka nosi granice, a kopija ima zasebnu prijavu. Lozinke generiraj s `openssl rand -hex 24` (Neon slabe lozinke odbija, a hex ne treba kodiranje u adresi).

```sh
export NEON_MAIN_OWNER_URL='postgres://<vlasnik>:<lozinka>@<endpoint>.<regija>.aws.neon.tech/ductura?sslmode=require'
for p in APP AUTH WORKER RETENTION; do read -rsp "Lozinka $p: " "NEON_${p}_PASSWORD"; echo; export "NEON_${p}_PASSWORD"; done
psql "$NEON_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
\getenv app NEON_APP_PASSWORD
\getenv auth NEON_AUTH_PASSWORD
\getenv worker NEON_WORKER_PASSWORD
\getenv retention NEON_RETENTION_PASSWORD
SET ROLE ductus_migrator;
SELECT format('CREATE ROLE %I LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', l, p),
       format('GRANT %I TO %I WITH INHERIT TRUE, SET FALSE', g, l),
       format('ALTER ROLE %I SET statement_timeout = ''15s''', l),
       format('ALTER ROLE %I SET idle_in_transaction_session_timeout = ''10s''', l)
  FROM (VALUES ('ductura_app', 'ductus_app', :'app'), ('ductura_auth', 'ductus_auth', :'auth'),
               ('ductura_worker', 'ductus_worker', :'worker'),
               ('ductura_retention', 'ductus_retention', :'retention')) AS v (l, g, p) \gexec
RESET ROLE;
SELECT rolname, rolconfig FROM pg_roles WHERE rolname LIKE 'ductura\_%' ORDER BY 1;
SQL
unset NEON_APP_PASSWORD NEON_AUTH_PASSWORD NEON_WORKER_PASSWORD NEON_RETENTION_PASSWORD
```

Zadnji upit mora za svaku prijavu pokazati obje granice. U bazama `ductus_logs` i `ductus_legal` isti blok ide bez `SET ROLE` i `RESET ROLE` (ondje uloge stvara vlasnik): `ductura_logs` s ulogom `ductus_logs_writer`, `ductura_logs_reader` s `ductus_logs_reader` i `ductura_legal` s `ductus_legal_app`.

Prijava za kopiju mora čitati sve tablice i zaobići RLS. Vlasnik ne može dodijeliti `pg_read_all_data` običnoj prijavi ako nad njom nema ADMIN, pa je stvori u **Neon konzoli** (Roles; dobiva `neon_superuser`) u oba projekta, npr. `ductura_backup`. Migracije oduzimaju CONNECT svima, pa ga kao vlasnik dodaj u svakoj bazi:

```sql
GRANT CONNECT ON DATABASE ductura TO ductura_backup; -- isto u ductus_legal i ductus_logs, svaki put spojen na tu bazu
```

Bez toga kopija staje s `version_unreadable`. Takva prijava smije i pisati, pa njezina adresa ide samo na cron job.

### Korak 3. Prijenos podataka (samo ako izvor ima podatke koje treba zadržati)

Nova produkcija bez podataka i staging s izmišljenim podacima ovaj korak preskaču: baza nastaje iz migracija, a staging se puni seedom.

Obični `pg_dump | pg_restore` ovdje ne prolazi: tablice posjeduju zasebne uloge, na njima je prisilni RLS, a vlasnik ni na Renderu ni na Neonu nije superuser. Zato postoji `scripts/neon/prenesi-bazu.sh`. Skripta provjeri obje strane, privremeno da vlasniku članstvo u vlasničkim ulogama (i oduzme ga i nakon greške), napravi `pg_dump`, vrati ga u **novu** bazu `<baza>_prijenos`, prenese prava na samu bazu i usporedi broj redaka svake tablice, sekvence, vlasnike, prava, RLS, politike, okidače i indekse. Podatke izvora ne mijenja i ništa ne briše.

Treba `psql`, `pg_dump` i `pg_restore` 17, a odredište iz koraka 2 s istim migracijama kao izvor.

1. Najavi prekid. U Renderu **Suspend** web, worker i cron usluge. Od tog trenutka nitko ne piše; skripta odbija rad dok je na izvoru itko spojen.
2. `pnpm backup:create` nad starim bazama i spremi skup: to je kopija za najgori slučaj.
3. Za svaku bazu:

   ```sh
   bash scripts/neon/prenesi-bazu.sh main   # zatim logs, zatim legal
   ```

   Adrese traži skriveno: izvor je **External Database URL** iz Rendera, odredište direktna adresa Neona, obje kao vlasnik. Nešifrirana kopija je u privremenoj mapi samo dok skripta radi.

4. Nakon „Gotovo” zamijeni imena naredbama koje skripta ispiše (`ductura` → `ductura_prazna`, `ductura_prijenos` → `ductura`). CONNECT za `ductura_backup` iz koraka 2 dodaj ponovno, jer se prava prijava ne prenose.
5. Provjeri da migracije ne čekaju: `migrate-locked.ts` na direktnoj adresi ne smije primijeniti ništa.

**Kad prijenos nije moguć.** Ako skripta javi da vlasnik izvora nema `BYPASSRLS`, `pg_dump` ne može pročitati tablice s prisilnim RLS-om i nijedna zastavica to ne zaobilazi (`--enable-row-security` bi tiho izostavio retke). Stani i traži od Renderove podrške kopiju kao superuser ili taj atribut. RLS na izvoru se ne isključuje.

### Korak 4. Prebacivanje

1. U Renderu upiši sve varijable iz „Koja adresa kamo” na web, worker i cron uslugu.
2. **Resume** web usluge i **Manual Deploy**.
3. Provjeri `GET /api/v1/ready`: mora biti **200** i `database: ok`. `/api/v1/health` nije dokaz, jer je 200 i kad baza ne radi.
4. Tek tada pokreni worker (`worker.started`, bez `*_unavailable` u zapisu) i ručno pokreni cron job kopije (`"ok": true`).
5. Prijavi se, otvori rad i spremi izmjenu; `state` u `/api/v1/health` mora biti `ok`.

### Povrat na Render

| Trenutak                                       | Što radiš                                                                                                                                                                                                  | Gubitak                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| prije koraka 4                                 | **Resume** usluga sa starim varijablama. Render baze nisu mijenjane.                                                                                                                                       | nema                          |
| nakon koraka 4, ali dok nitko nije ništa pisao | vrati stare adrese u varijable i **Manual Deploy**. Upit s praznim granicama ne treba na Renderovoj adresi.                                                                                                | nema                          |
| nakon koraka 4, s novim podacima na Neonu      | **Suspend** svih usluga, `prenesi-bazu.sh` u obrnutom smjeru (izvor je Neon, odredište Render), zamjena imena na Renderu, stare adrese, **Manual Deploy**. Render baza mora imati iste migracije kao Neon. | nema, uz prekid rada          |
| Neon ne odgovara, a povrat je hitan            | stare adrese ili skup iz zadnje noćne kopije                                                                                                                                                               | sve upisano od te točke dalje |

Render baze i `*_prazna` na Neonu brišeš tek kad je prijenos prihvaćen i barem jedna noćna kopija s Neona uspješno vraćena na probu.

## Objava na produkciju

Spajanje na `main` ne smije samo objaviti ništa. Zato sve tri usluge u `render.yaml` imaju `autoDeployTrigger: "off"`. Bez tog polja Render novu uslugu objavljuje na **svaki** push na granu, prije migracija ([Blueprint spec](https://render.com/docs/blueprint-spec)).

Svaka objava ide samo na Danielovu izričitu riječ, a pokreće je Daniel, ovim redom ([OPERATIONS.md](OPERATIONS.md) §4.3):

1. Migracije: `pnpm release:migrate` za svaku bazu koju izdanje mijenja, s točno onog commita koji se objavljuje.
2. U Renderu na svakoj usluzi **Manual Deploy** istog commita: web, worker, pa cron job kopije.
3. Provjera: `/api/v1/ready` vraća 200.

Dvije stvari polje samo ne rješava:

- **Auto Sync Blueprinta.** Render promjenu u `render.yaml` zadano primjenjuje čim stigne na granu i ponovno objavljuje pogođene usluge ([dokumentacija](https://render.com/docs/infrastructure-as-code)). Ne piše da ga `autoDeployTrigger: "off"` u tome sprječava. Zato na Blueprintu, **Settings → Auto Sync**, stoji **No**, a promjena se primjenjuje ručno (**Manual sync**). I **Manual sync** može objaviti pogođene usluge, pa vrijedi isti redoslijed: prvo migracije (korak 1), tek onda **Manual sync**.
- **Prvo stvaranje.** **Deploy Blueprint** odmah pokreće objavu, pa se klikne tek kad su baze, migracije i prijave spremne.

## Što Daniel radi ručno

1. S računala s repoom i direktnim adresama vlasnika na Neonu postavljaš uloge, migracije i prijave („Baza na Neonu”, koraci 1 i 2). `pnpm db:migrate` koristi `docker compose`, pa na udaljenoj bazi ne radi. Slika ima samo `dist/server.js` i ne može migrirati. Prijave procesa (`app-login.sql`, `auth-login.sql`, `worker-login.sql`) odbijaju TCP i nose lokalne lozinke. Zato iste uloge stvaraš ručno, s vlastitim lozinkama, koje ne idu u repo. Za worker je to prijava s istim atributima kao `db/main/local/worker-login.sql`: `LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, jedino članstvo u `ductus_worker` (bez `SET`), nikad prijava web procesa ni vlasnik baze. Njezin URL ide u `WORKER_DATABASE_URL` worker usluge, ni u jednu varijablu web usluge.
2. U Renderu: **New → Blueprint**, repo `ductura/Institution_server`, grana `main`. Render stvori usluge i pita za varijable sa `sync: false`. Baza ne stvara, a **Deploy Blueprint** odmah objavljuje, pa korak 1 mora biti gotov. Odmah zatim na Blueprintu isključi **Auto Sync** („Objava na produkciju”).
3. Prijava radi tek s pravom registracijom kod Srca. Slika testnog servera (`--target test-server`, lažni OIDC) nikad ne ide na Render ni na javni URL (D-09).
4. Varijable worker usluge `ductura-institution-worker` upisuješ prema tablici „Worker proces”. Blueprint sync stvara worker uslugu i može pokrenuti deploy, pa se PR s ovom izmjenom spaja tek uz Danielov pristanak.
5. Varijable cron joba `ductura-institution-backup` i bucket postavljaš prema [pogon/backup.md](pogon/backup.md), „Noćno pokretanje (Render cron job)”.
6. Adresu usluge upisuješ u `INSTITUTION_SERVER_URL` Aplication_servera i umjesto rezerviranog hosta u `vercel.json` Preloadera i fronta institucije.

## Gradnja lokalno

```sh
docker build -f infra/web/Dockerfile -t institution-server .
```

Postavljanje usluga i baza, registry i deploy nisu dio ovog PR-a.

## Provjera bez Rendera

- `infra/web/render-blueprint.test.ts` (u `pnpm test`) drži `render.yaml` usklađenim s kodom. Provjerava:
  - jednu Docker web uslugu produkcijske faze s health checkom na postojećoj ruti;
  - worker uslugu iz iste slike i faze, s naredbom `dist/worker.js` i istim zastavicama nodea kao `CMD` slike, sa svim varijablama koje worker čita i bez prijava web procesa;
  - da nijedna usluga ne objavljuje sama na push (`autoDeployTrigger: "off"`);
  - da svaka varijabla nosi samo ime (`sync: false`, bez vrijednosti);
  - da su navedene sve četiri baze iz `server/database/registry.ts`, sve varijable koje prijava traži i `APP_ORIGIN`;
  - da nijedna varijabla nije prekidač lokalnog rada ili testova (`NODE_ENV`, `DUCTURA_MODE`, `DUCTUS_DEV_SIGNING_KEY_FILE`);
  - da Blueprint nema baza ni varijable povezane s Render bazom, a da ovaj dokument traži Neon u Frankfurtu na glavnoj verziji PostgreSQL-a iz CI-ja;
  - da je svaka varijabla obiju usluga opisana u ovom dokumentu.
- Pokretanje kao na Renderu, bez Dockera: `pnpm build`, zatim `node --disallow-code-generation-from-strings dist/server.js` s varijablama iz tablice (lokalne prijave baze i izmišljene vrijednosti, bez `NODE_ENV`). Proces se diže i `GET /api/v1/health` vraća 200. Prijava odgovara 503 dok `OIDC_*` ne vode na pravog pružatelja.
- Worker kao na Renderu, bez Dockera: `node --disallow-code-generation-from-strings dist/worker.js` s `WORKER_DATABASE_URL`, `WORKER_EVIDENCE_DOMAIN_ID` i `APP_ORIGIN`. Proces piše `worker.started` i gasi se na SIGTERM.

## Otvoreno

- **Granice veze u kodu:** `appPoolConfig` šalje `statement_timeout` i `idle_in_transaction_session_timeout` kao parametre pokretanja, pa pooled adresa radi samo uz prazne vrijednosti u upitu i granice na prijavi („Baza na Neonu”). Trajno rješenje je izmjena u `server/database/`, zaseban zadatak.
- **Vraćanje šifrirane kopije glavne baze** (`pnpm backup:restore … main --remote`) kao vlasnik bez superusera ne prolazi, ni na Neonu ni na Renderu ([OPERATIONS.md](OPERATIONS.md) §5). Zaseban zadatak.
- `docs/privacy/09-popis-podobradivaca.md` i `docs/pogon/backup.md` još opisuju Render baze; Neon kao podobrađivač i njegov ugovor o obradi podataka čekaju vlasnika. Prije toga na Neon ne idu osobni podaci.
- `render.staging.yaml` još stvara Render baze ([STAGING.md](STAGING.md), „Staging na Neonu”).

- Izvoz podataka studenta: worker paket sprema u `DUCTURA_STUDENT_DATA_EXPORT_DIRECTORY`, a preuzimanje ga čita na web usluzi. Dvije Render usluge ne dijele disk, pa ta varijabla ovdje nije zadana i izvoz se u produkciji ne sprema dok paket ne ide u zajedničku pohranu (zaseban zadatak).
- Staging Blueprint (`render.staging.yaml`) još nema worker uslugu.
- `HEALTHCHECK` slike gađa `/api/v1/health`; Render ga za worker ne koristi, ali `docker run` slike s naredbom workera kontejner označi `unhealthy`.
