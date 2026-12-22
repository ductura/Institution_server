# Objava: Render

Ovo je produkcija (`render.yaml`, grana `main`). Staging se diže s migracijske grane iz zasebnog Blueprinta `render.staging.yaml`; koraci, vrijednosti i otvorene stavke su u [STAGING.md](STAGING.md).

Institution_server ide na **Render** kao dvije Docker usluge iz iste slike: web usluga (API, `dist/server.js`) i pozadinski worker (`dist/worker.js`). Slika je postojeći `infra/web/Dockerfile` (završna, produkcijska faza). `render.yaml` ga samo koristi. Na Vercelu nije: proces stalno drži veze na tri baze i pozadinske poslove.

## Datoteke

- `render.yaml`: Blueprint s web uslugom `ductura-institution-server` (regija frankfurt, `dockerfilePath: ./infra/web/Dockerfile`, kontekst korijen repoa, health check `GET /api/v1/health`), worker uslugom `ductura-institution-worker` (niže, „Worker proces”) i dvije baze PostgreSQL 17: `ductura-institution-db` (baza `ductura`) i `ductura-institution-logs-db` (baza `ductus_logs`). Plan nije zadan ni za jednu uslugu, pa ga biraš u Renderu.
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

`*_DATABASE_URL` nisu povezani s `fromDatabase`. Render za bazu daje URL vlasnika, a server traži zasebne uloge s ograničenim pravima (`db/main/local`, `db/logs/local`, `db/legal/local`). Pri pokretanju je obvezan samo `APP_DATABASE_URL`. Bez ostalih se proces diže, ali bez njih ne rade prijava ni potvrđivanje WebAuthna (`AUTH_DATABASE_URL`) ni zapisi.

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
| `WORKER_DATABASE_URL`                                                                                         | obvezno: prijava uloge `ductus_worker` u bazu `ductura` (niže, „Što Daniel radi ručno”, korak 2); bez nje worker ne kreće (kod 78)                   |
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
| `DUCTURA_BACKUP_URL_MAIN`, `DUCTURA_BACKUP_URL_LOGS`, `DUCTURA_BACKUP_URL_LEGAL`     | prijava koja smije čitati sve tablice svake baze                                    |
| `DUCTURA_BACKUP_S3_ENDPOINT`, `DUCTURA_BACKUP_S3_BUCKET`, `DUCTURA_BACKUP_S3_REGION` | bucket u EU                                                                         |
| `DUCTURA_BACKUP_S3_ACCESS_KEY_ID`, `DUCTURA_BACKUP_S3_SECRET_ACCESS_KEY`             | token koji smije čitati i pisati, ne brisati                                        |
| `DUCTURA_BACKUP_S3_PREFIX`                                                           | neobavezno, zadano `ductura`                                                        |
| `DUCTURA_BACKUP_S3_RETENTION_DAYS`                                                   | `off`: stare skupove briše pravilo životnog ciklusa bucketa, ne naredba             |

Postupak i ručni koraci: [pogon/backup.md](pogon/backup.md), „Noćno pokretanje (Render cron job)”.

## Što Daniel radi ručno

1. U Renderu: **New → Blueprint**, repo `ductura/Institution_server`, grana `main`. Render stvori uslugu i obje baze i pita za varijable sa `sync: false`.
2. U instanci `ductura-institution-db` stvaraš bazu `ductus_legal`. Zatim, s računala s repoom i vanjskim URL-om baze, pokrećeš skripte uloga i migracija kao lokalno (`db/*/local/migrator.sql`, `scripts/db/migrate-locked.ts`). `pnpm db:migrate` koristi `docker compose`, pa na Renderu ne radi izravno. Slika ima samo `dist/server.js` i ne može migrirati. Prijave procesa (`app-login.sql`, `auth-login.sql`, `worker-login.sql`) odbijaju TCP i nose lokalne lozinke. Na Renderu zato iste uloge stvaraš ručno, s vlastitim lozinkama, koje ne idu u repo. Za worker je to prijava s istim atributima kao `db/main/local/worker-login.sql`: `LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, jedino članstvo u `ductus_worker` (bez `SET`), nikad prijava web procesa ni vlasnik baze. Njezin URL ide u `WORKER_DATABASE_URL` worker usluge, ni u jednu varijablu web usluge.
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
  - da svaka varijabla nosi samo ime (`sync: false`, bez vrijednosti);
  - da su navedene sve četiri baze iz `server/database/registry.ts`, sve varijable koje prijava traži i `APP_ORIGIN`;
  - da nijedna varijabla nije prekidač lokalnog rada ili testova (`NODE_ENV`, `DUCTURA_MODE`, `DUCTUS_DEV_SIGNING_KEY_FILE`);
  - da su baze u regiji usluge, na glavnoj verziji PostgreSQL-a iz CI-ja;
  - da je svaka varijabla obiju usluga opisana u ovom dokumentu.
- Pokretanje kao na Renderu, bez Dockera: `pnpm build`, zatim `node --disallow-code-generation-from-strings dist/server.js` s varijablama iz tablice (lokalne prijave baze i izmišljene vrijednosti, bez `NODE_ENV`). Proces se diže i `GET /api/v1/health` vraća 200. Prijava odgovara 503 dok `OIDC_*` ne vode na pravog pružatelja.
- Worker kao na Renderu, bez Dockera: `node --disallow-code-generation-from-strings dist/worker.js` s `WORKER_DATABASE_URL`, `WORKER_EVIDENCE_DOMAIN_ID` i `APP_ORIGIN`. Proces piše `worker.started` i gasi se na SIGTERM.

## Otvoreno

- Izvoz podataka studenta: worker paket sprema u `DUCTURA_STUDENT_DATA_EXPORT_DIRECTORY`, a preuzimanje ga čita na web usluzi. Dvije Render usluge ne dijele disk, pa ta varijabla ovdje nije zadana i izvoz se u produkciji ne sprema dok paket ne ide u zajedničku pohranu (zaseban zadatak).
- Staging Blueprint (`render.staging.yaml`) još nema worker uslugu.
- `HEALTHCHECK` slike gađa `/api/v1/health`; Render ga za worker ne koristi, ali `docker run` slike s naredbom workera kontejner označi `unhealthy`.
