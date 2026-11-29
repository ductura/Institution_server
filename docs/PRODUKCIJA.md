# Produkcija: prvo postavljanje

Operaterski priručnik za prvo postavljanje produkcije Ducture, po uzoru na [STAGING.md](STAGING.md). **Ništa se ne izvodi dok vlasnik ne odobri trošak i početak**: produkcija se još ne plaća i ne stvara. Dokument i skripte samo pripremaju korake; koraci 3 do 14 plana produkcije traže vlasnika (račune, naplatu, tajne). Plan, cijene i redoslijed (odjeljci 2, 5 i 7) vode se u planu produkcije izvan ovog repoa; ovdje su samo koraci koje u repou možemo provjeriti.

Produkcija je `render.yaml` na grani `main` ([DEPLOY.md](DEPLOY.md)); staging je `render.staging.yaml` ([STAGING.md](STAGING.md)). **Staging imena (`ductura_stg_*`, `ductura-staging-signer`, `demo-*`) u produkciji se ne koriste.** Seed i lažni OIDC pružatelj u produkciju ne idu nikad (D-09).

Pravila koja vrijede za svaki korak:

- Tajne (lozinke baza, `OIDC_CLIENT_SECRET`, `DUCTURA_PROVISIONING_TOKEN`, pristupni ključevi IAM korisnika) upisuješ samo u Render i u ljusku operatera, nikad u repo, chat, povijest naredbi ni zapis. Lozinke generira operater (npr. `openssl rand -base64 24`, najmanje 16 znakova), čita ih `read -rs` i nikad ih ne ispisuje.
- URL vlasnika baze (External Database URL) je samo u ljusci operatera: `PROD_MAIN_OWNER_URL`, `PROD_LOGS_OWNER_URL`. U varijablama Render usluge su samo prijave s ograničenim pravima i **interni** host.
- Migracije se ne primjenjuju iz agenta ni iz CI-ja nego ih operater pokreće ručno ([OPERATIONS.md](OPERATIONS.md)).
- Naredbe su za bash (Git Bash ili WSL) i pokreću se u korijenu repoa `Institution_server` na grani `main`, nakon `pnpm install`. Treba `psql` 15 ili noviji, `perl`, `openssl` i `aws` CLI v2.

## Imena prijava i uloga

Uloge baza su iste kao na stagingu (zadaje ih `migrator.sql`); razlikuju se samo imena prijava procesa.

| Prijava                    | Baza          | Član uloge           | Varijabla usluge                       |
| -------------------------- | ------------- | -------------------- | -------------------------------------- |
| `ductura_prod_app`         | `ductura`     | `ductus_app`         | `APP_DATABASE_URL`                     |
| `ductura_prod_auth`        | `ductura`     | `ductus_auth`        | `AUTH_DATABASE_URL`                    |
| `ductura_prod_logs`        | `ductus_logs` | `ductus_logs_writer` | `LOGS_DATABASE_URL`                    |
| `ductura_prod_logs_reader` | `ductus_logs` | `ductus_logs_reader` | `LOGS_READER_DATABASE_URL` (po izboru) |

Worker u produkciji još ne postoji (`DUCTUS_EVIDENCE_ASYNC_SIGNING` je isključen, [DEPLOY.md](DEPLOY.md)), pa ni njegova prijava. AWS korisnici su `ductura-prod-evidence-<oznaka>` i `ductura-prod-signer-<oznaka>`, po ustanovi.

## 1. Odluke i računi (vlasnik)

Prije svega ostalog: odobren trošak, Render Pro radni prostor, Vercel Pro tim, AWS račun (odvojen od staginga ili isti uz odvojene IAM korisnike: **nije odlučeno**), naplatna uzbuna na AWS-u, DNS i DMARC na Cloudflareu. Dok to ne postoji, ne radi se ništa od koraka niže.

## 2. Render: Blueprint iz `render.yaml`

1. **New → Blueprint**, repo `ductura/Institution_server`, grana `main`, **Blueprint Path** `render.yaml`. To je prvi deploy i prvi trošak.
2. `render.yaml` ne zadaje plan ni KMS/AWS varijable: planove biraš u Renderu, a varijable `DUCTUS_KMS_*` i `AWS_*` dodaješ po koraku 7 (vidi [DEPLOY.md](DEPLOY.md)).
3. Prvi deploy pada (server bez ispravnog `APP_DATABASE_URL` izlazi s kodom 78) dok ne napraviš korake 4 i 5. To je očekivano.
4. Zapiši **External** URL obje baze (samo za ljusku, koraci 4 i 5) i **Internal** host (za varijable usluge).

## 3. AWS: S3, KMS i IAM korisnici

Skripta [aws-postavi.sh](../scripts/prod/aws-postavi.sh) radi sve što se može napraviti u repou; politike su u [scripts/prod/iam/](../scripts/prod/iam/). Zadano je samo ispis plana, ništa se ne zove prema AWS-u.

```sh
# 1) Plan (nema poziva prema AWS-u):
bash scripts/prod/aws-postavi.sh --ustanove fpzg
# 2) Stvarno stvaranje, tek kad je vlasnik spreman (traži potvrdu DA):
bash scripts/prod/aws-postavi.sh --ustanove fpzg --primijeni
```

Po ustanovi nastaje:

- **S3 spremnik** `<prefiks>-<oznaka>` (zadani prefiks `ductura-prod-evidence`; ime je jedinstveno na cijelom AWS-u, zadaj `--prefiks` ako je zauzeto): blokiran javni pristup, versioning, SSE-S3, `BucketOwnerEnforced`, politika samo-TLS i lifecycle za stare verzije (zadano 90 dana, `--dana`; **D-30 je PRIJEDLOG**, rok potvrđuje FPZG). **Bez Object Locka** (odluka vlasnika).
- **KMS ključ** `alias/ductura-prod-signing-<oznaka>`, asimetrični `ECC_NIST_EDWARDS25519` (Ed25519, `SIGN_VERIFY`). Server potpisuje algoritmom `ED25519_SHA_512` i traži puni ARN ključa, ne alias (`server/external/keys/aws-kms-ed25519-signer.ts`, `server/settings/kms.ts`).
- **IAM korisnici** bez pristupnih ključeva: `ductura-prod-evidence-<oznaka>` smije `s3:GetObject` i `s3:PutObject` na objekte spremnika te `s3:ListBucket` na spremnik (bez `ListBucket` S3 za nepostojeći objekt odgovara 403 umjesto `NoSuchKey`, a server po `NoSuchKey` razlikuje "nema objekta"; `HeadObject` pokriva `GetObject`); `ductura-prod-signer-<oznaka>` smije samo `kms:Sign`, `Verify`, `GetPublicKey` i `DescribeKey` na tom ključu.

**Regija.** Zadano `eu-central-1` (`--regija` ili `PROD_AWS_REGIJA`). Na stagingu je pravilo organizacije AWS računa blokiralo stvaranje KMS ključa u `eu-central-1`, pa je staging u `eu-north-1` ([STAGING.md](STAGING.md), tablica varijabli). Za produkciju ili ukloni pravilo ili zadaj `--regija eu-north-1` (također EU). Regija spremnika, ključa, `EVIDENCE_STORAGE_DOMAINS` i `DUCTUS_KMS_REGION` mora biti ista.

Pristupne ključeve stvara vlasnik ručno (`aws iam create-access-key --user-name ...`), izlaz odmah ide u Render i ne zapisuje se nigdje drugdje. Prije spajanja pohrane pokreće se ugovorni test pohrane protiv stvarnog spremnika ([STAGING.md](STAGING.md), "Ugovorni test pohrane protiv stvarnog dobavljača"); tek tada se capability upisuje u `EVIDENCE_STORAGE_DOMAINS`.

## 4. Vercel i DNS (vlasnik)

Projekt iz repoa `Institution_front_web_chrome`, korijen `packages/app`, produkcijska grana `main` (staging prati migracijsku granu), `INSTITUTION_SERVER_URL` = adresa Render usluge bez kose crte, domena `ductura.org`. `/` još nema stranicu ([STAGING.md](STAGING.md), "Otvoreno"): prije javne objave odluči preusmjerenje na `/aplikacija`.

## 5. Uloge, migracije i prijave glavne baze i baze zapisa

Isti postupak kao [STAGING.md](STAGING.md), koraci 3 i 4, uz produkcijska imena. Staging skripta `scripts/staging/baze.sh` ima ugrađena staging imena, pa se **ne koristi**. Ime baze mora biti točno `ductura` odnosno `ductus_logs` (`migrate-locked.ts` drugo ne prima). Ako Render doda sufiks, na istoj instanci stvori bazu s točnim imenom i prebaci URL na nju, kao u [STAGING.md](STAGING.md).

### 5a. Glavna baza `ductura`

```sh
# URL vlasnika (External Database URL) samo u ovoj ljusci.
export PROD_MAIN_OWNER_URL='postgres://...frankfurt-postgres.render.com/ductura?sslmode=require'

# Vlasništvo sheme public natrag na pg_database_owner (Render ga daje svom korisniku).
psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q -c "DO \$\$ BEGIN
    IF (SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'public') <> 'pg_database_owner' THEN
      ALTER SCHEMA public OWNER TO pg_database_owner;
    END IF;
  END \$\$"

psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -c "SELECT rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname = current_user"
# rolcreaterole mora biti t; bez toga stani i javi u Owner queue (B0.1). rolbypassrls zapiši (korak 14).

psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "SET createrole_self_grant = 'set, inherit'" \
  -c "CREATE ROLE ductus_migrator NOLOGIN NOSUPERUSER CREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS"
psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q -f db/main/local/migrator.sql
node scripts/db/migrate-locked.ts --url "$PROD_MAIN_OWNER_URL&role=ductus_migrator"
```

Naredba `CREATE ROLE ductus_migrator` pada ako uloga već postoji (ponovno pokretanje): tada je preskoči. Migracije se ponavljaju sigurno (runner drži zaključavanje, D-91).

### 5b. Prijave `ductura_prod_app` i `ductura_prod_auth`

```sh
export MSYS2_ENV_CONV_EXCL='PROD_APP_PASSWORD;PROD_AUTH_PASSWORD;PROD_LOGS_PASSWORD;PROD_LOGS_READER_PASSWORD'
read -rs PROD_APP_PASSWORD && read -rs PROD_AUTH_PASSWORD && export PROD_APP_PASSWORD PROD_AUTH_PASSWORD
psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
\getenv app_password PROD_APP_PASSWORD
\getenv auth_password PROD_AUTH_PASSWORD
SET ROLE ductus_migrator;
CREATE ROLE ductura_prod_app LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE ductura_prod_auth LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
SELECT format('ALTER ROLE ductura_prod_app PASSWORD %L', :'app_password') \gexec
SELECT format('ALTER ROLE ductura_prod_auth PASSWORD %L', :'auth_password') \gexec
GRANT ductus_app TO ductura_prod_app WITH INHERIT TRUE, SET FALSE;
GRANT ductus_auth TO ductura_prod_auth WITH INHERIT TRUE, SET FALSE;
RESET ROLE;
SQL
unset PROD_APP_PASSWORD PROD_AUTH_PASSWORD
```

### 5c. Baza zapisa `ductus_logs` (druga instanca)

```sh
export PROD_LOGS_OWNER_URL='postgres://...frankfurt-postgres.render.com/ductus_logs?sslmode=require'
psql "$PROD_LOGS_OWNER_URL" -v ON_ERROR_STOP=1 -q -c "DO \$\$ BEGIN
    IF (SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'public') <> 'pg_database_owner' THEN
      ALTER SCHEMA public OWNER TO pg_database_owner;
    END IF;
  END \$\$"
psql "$PROD_LOGS_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "SET createrole_self_grant = 'set, inherit'" \
  -c "CREATE ROLE ductus_logs_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS"
psql "$PROD_LOGS_OWNER_URL" -v ON_ERROR_STOP=1 -q -f db/logs/local/migrator.sql
node scripts/db/migrate-locked.ts --database logs --url "$PROD_LOGS_OWNER_URL&role=ductus_logs_migrator"

read -rs PROD_LOGS_PASSWORD && export PROD_LOGS_PASSWORD
psql "$PROD_LOGS_OWNER_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
\getenv logs_password PROD_LOGS_PASSWORD
CREATE ROLE ductura_prod_logs LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
SELECT format('ALTER ROLE ductura_prod_logs PASSWORD %L', :'logs_password') \gexec
GRANT ductus_logs_writer TO ductura_prod_logs WITH INHERIT TRUE, SET FALSE;
SQL
unset PROD_LOGS_PASSWORD
```

Čitač zapisa (`LOGS_READER_DATABASE_URL`, po izboru; bez njega `GET /api/v1/ops/events` daje 503) je ista naredba s `ductura_prod_logs_reader`, lozinkom `PROD_LOGS_READER_PASSWORD` i `GRANT ductus_logs_reader`.

Iz toga slažeš URL-ove za Render: `postgres://ductura_prod_app:<lozinka>@<interni-host>/ductura`, `postgres://ductura_prod_auth:<lozinka>@<interni-host>/ductura`, `postgres://ductura_prod_logs:<lozinka>@<interni-host>/ductus_logs`. URL vlasnika nikad ne ide u varijable usluge.

## 6. Pravna baza: samo stvaranje, migracije blokirane

U klasteru glavne baze stvori praznu bazu `ductus_legal` ([DEPLOY.md](DEPLOY.md)):

```sh
printf '%s\n' "SELECT 'CREATE DATABASE ductus_legal' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'ductus_legal')" '\gexec' \
  | psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q
```

**Dalje se ne ide.** `db/legal/local/migrator.sql` i prva pravna migracija ne rade bez superusera, a `scripts/staging/pravna-baza.sh` se u produkciji **ne koristi**: nakon njega nitko ne može ponovno pokrenuti migrator. Migracije pravne baze čekaju novu pravnu migraciju koja dopušta migrator bez superusera (kritično, odobrava orkestrator). Do tada `LEGAL_DATABASE_URL` ostaje prazan; `/api/v1/health` i `/api/v1/ready` odgovaraju 200 ([STAGING.md](STAGING.md), "Otvoreno").

## 7. Varijable usluge na Renderu

Po tablici u [DEPLOY.md](DEPLOY.md): `APP_ORIGIN=https://ductura.org`, interni URL-ovi iz koraka 5, `TRUSTED_PROXIES`, `DUCTUS_AUTH_PROVIDER=aai-eduhr`, `OIDC_*` (tek kad postoji registracija kod Srca), `DUCTURA_PROVISIONING_TOKEN` (nova vrijednost, najmanje 32 znaka, nikad ona sa staginga), `EVIDENCE_STORAGE_DOMAINS` i `EVIDENCE_S3_*`, `DUCTUS_KMS_PROVIDER=aws`, `DUCTUS_KMS_KEY_ID` (puni ARN ključa), `DUCTUS_KMS_REGION` i ključ signera (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`). **`DUCTURA_DEPLOYMENT` se ne postavlja** (bez nje produkcijska gradnja odbija lažnog pružatelja). Sve tri `DUCTUS_KMS_*` ili nijedna.

## 8. Ključ potpisa u registar ključeva (korak 9 plana)

Bez upisanog javnog ključa `POST /api/v1/evidence/commit` odgovara 503 `signing` iako `/ready` javlja `signing: ok` ([STAGING.md](STAGING.md), korak 6b). Isti postupak kao na stagingu, s oznakom stvarne ustanove (`PROD_INSTITUTION_SLUG`, redak u `identity.institution`) i uz uvjet da za nju već postoji redak u `evidence.domain` (inače provjera pada s "receipt key not registered"). Javni ključ nije tajna; čita ga signer ključ postavljen samo u ovoj ljusci.

```sh
export PROD_KMS_KEY_ARN='arn:aws:kms:...'       # isti kao DUCTUS_KMS_KEY_ID
export PROD_KMS_REGION='eu-...'                 # isti kao DUCTUS_KMS_REGION
export PROD_INSTITUTION_SLUG='...'
PROD_KEY_B64U=$(aws kms get-public-key --region "$PROD_KMS_REGION" --key-id "$PROD_KMS_KEY_ARN" \
  --query PublicKey --output text | tr -d '\r\n' | tr '+/' '-_' | tr -d '=')
psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -c "GRANT ductus_identity, ductus_evidence TO CURRENT_USER WITH INHERIT FALSE, SET TRUE"
PGOPTIONS='-c role=ductus_identity' psql "$PROD_MAIN_OWNER_URL" -1 -v ON_ERROR_STOP=1 -q \
  -v key_arn="$PROD_KMS_KEY_ARN" -v key_b64u="$PROD_KEY_B64U" -v slug="$PROD_INSTITUTION_SLUG" <<'SQL'
SELECT id AS prod_institution FROM identity.institution WHERE slug = :'slug' \gset
SET ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
SELECT :'key_arn', :'key_arn', d.id, d.institution_id, 'receipt', 'Ed25519', :'key_b64u',
       date_trunc('minute', now())
  FROM evidence.domain d WHERE d.institution_id = :'prod_institution'
ON CONFLICT DO NOTHING;
SELECT count(*) = 1 AS registered FROM evidence.signing_key k
 WHERE k.institution_id = :'prod_institution' AND k.key_base64url = :'key_b64u'
   AND k.purpose = 'receipt' AND k.revoked_at IS NULL \gset
\if :registered
\else
  DO $$ BEGIN RAISE EXCEPTION 'receipt key not registered'; END $$;
\endif
RESET ROLE;
SQL
psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -c "REVOKE ductus_identity, ductus_evidence FROM CURRENT_USER"
```

Prvi administrator ustanove: [PRVI-ADMINISTRATOR.md](PRVI-ADMINISTRATOR.md).

## 9. Provjere (korak 12 plana)

1. **Manual Deploy** u Renderu; log gradnje ne smije sadržavati `.env*` u kontekstu ([DEPLOY.md](DEPLOY.md)).
2. `GET <adresa usluge>/api/v1/health` i `GET https://ductura.org/api/v1/health` vraćaju 200.
3. `GET /api/v1/ready` vraća 200, a `storage` i `signing` su `ok` ([OPERATIONS.md](OPERATIONS.md)), i na adresi usluge i kroz `https://ductura.org/api/v1/`.
4. Prijava (tek uz registraciju kod Srca), `/api/v1/me`, commit rada i čitanje iz S3 **samo s izmišljenim podacima** prije ikakvog pravog korisnika.

## 10. Sigurnosne kopije i proba povrata (korak 14 plana)

Render: PITR i logičke kopije (7 dana s Pro radnim prostorom), ali u istoj regiji kao baza. Izvanrenderska kopija je skripta [kopija-baze.sh](../scripts/prod/kopija-baze.sh): `pg_dump` u custom formatu glavne baze i baze zapisa u mapu `~/ductura-kopije` (zadano; `KOPIJA_MAPA`), zatim proba povrata u **praznu lokalnu** bazu s usporedbom broja redaka svake tablice.

```sh
export PROD_MAIN_OWNER_URL='...' PROD_LOGS_OWNER_URL='...'      # samo u ljusci
export KOPIJA_LOKALNI_URL='postgres://postgres@localhost:5432/postgres'   # lokalni PostgreSQL 17, superuser
bash scripts/prod/kopija-baze.sh            # obje baze, dump i proba
bash scripts/prod/kopija-baze.sh --bez-probe --zapisi   # samo dump baze zapisa
```

Skripta odbija probu ako `KOPIJA_LOKALNI_URL` nije lokalni host, privremenu bazu `kopija_proba_*` (i uloge koje je sama stvorila) briše uvijek, ne ispisuje URL, lozinku ni host i izlazi s 0 samo bez razlike. Redci se broje prije i poslije dumpa jer izvor živi: vraćeni broj mora biti u tom rasponu. Tablica koju uloga zbog RLS-a ne smije brojati preskače se i javlja se.

**Ograničenje: glavna baza i RLS.** Većina tablica glavne baze ima prisilni RLS (`FORCE ROW LEVEL SECURITY`). `pg_dump` radi s `row_security=off` i na takvoj tablici pada ako uloga nije superuser ni `BYPASSRLS`. Vlasnik baze na Renderu nema `BYPASSRLS` (`rolbypassrls = f`, [STAGING.md](STAGING.md)), pa `kopija-baze.sh` s njegovim URL-om za glavnu bazu staje s jasnom porukom prije dumpa. Dok se ne odluči koja uloga smije praviti kopiju (kritično za RLS), izvanrenderska kopija glavne baze je otvorena, a oslanjamo se na Renderove kopije i PITR; baza zapisa i dalje ide ovom skriptom. RLS se zbog kopije ne slabi.

Prije prve objave: probni povrat PITR-a u novu instancu uz usporedbu sintetičkog retka, i proba povrata baze i bucketa ([scripts/operations/restore-drill/README.md](../scripts/operations/restore-drill/README.md)). Replika spremnika i prijenos kopija u zaseban S3 spremnik izvan Rendera još nisu napravljeni.

## Otvoreno

- Račun AWS-a (odvojen ili isti), regija KMS ključa (pravilo organizacije) i prefiks spremnika: odluke vlasnika.
- D-30 rokovi čuvanja: do potvrde FPZG-a lifecycle (90 dana za stare verzije) je privremen.
- Pravna baza: migracije blokirane do nove pravne migracije (korak 6).
- Izvanrenderska kopija glavne baze: treba ulogu koja smije čitati tablice s prisilnim RLS-om (korak 10).
- Ugovorni test pohrane protiv stvarnog S3-a, uključujući potvrdu da je `s3:ListBucket` dovoljan uz `GetObject` i `PutObject`.
- `TRUSTED_PROXIES`, hosting proxyja i stranica `/`: kao u [STAGING.md](STAGING.md), "Otvoreno".
- AAI@EduHr registracija, DPIA i DPA s podizvršiteljima: izvan ovog dokumenta.
