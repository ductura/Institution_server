# Sigurnosna kopija baza i vraćanje

Dnevna šifrirana logička kopija svih baza servera, njezina kopija na S3-kompatibilnoj pohrani u EU i postupak vraćanja (POG-BACKUP, POG-BACKUP-S3; DAN-1016, DAN-889 dio 1, DAN-1021; kontekst DAN-1012). Pravilo je Ductus `docs/backend/baza-i-pogon.md` §4.7: uz PITR upravljane baze postoji dnevni `pg_dump`, šifriran alatom `age`, u spremniku drugog dobavljača. Kopija postoji tek kad je vraćanje dokazano.

## Što se kopira

Svaka baza iz `scripts/db/databases.ts`, istim redom kao `pnpm db:migrate`:

| Ime     | Baza           | Lokalno (stog i CI) |
| ------- | -------------- | ------------------- |
| `main`  | `ductura`      | `127.0.0.1:54329`   |
| `logs`  | `ductus_logs`  | `127.0.0.1:54330`   |
| `legal` | `ductus_legal` | `127.0.0.1:54329`   |

Kopija je `pg_dump --format=custom` jedne baze. Ne sadrži uloge klastera ni prava na samu bazu (`CONNECT`), pa se prije vraćanja u novi klaster uloge postavljaju kao kod migracija (`db/*/local/migrator.sql` i datoteke prijava). Odsječci u bucketu nisu u kopiji baze; kopija bucketa (DAN-1017) je zaseban zadatak.

**Prilozi (TEH-159).** Slike, crteži, istraživački prilozi i materijali kolegija nisu u bazi, nego u mapi `DUCTURA_ATTACHMENT_DIRECTORY`. Kad naredba ima tu varijablu, u isti skup ide i cijela mapa: `tar` kroz `age`, u dijelovima od oko 1 GiB (`files_001.dump.age` i dalje). Kopira se nakon baza, pa svaki redak iz kopije baze ima svoju datoteku. Bez varijable ispis ima `"files":"off"` i skup nosi samo baze.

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
| `DUCTURA_ATTACHMENT_DIRECTORY`  | Mapa priloga; ako se ne može čitati, `files_unreadable` i izlaz 2                 |
| `DUCTURA_PG_BIN_DIR`            | Mapa s `pg_dump` i `psql` iste ili novije verzije od poslužitelja (zadano `PATH`) |

Svaka pokrenuta sesija dobiva mapu `ductura-backup-GGGGMMDDTHHMMSSZ` (UTC) s datotekama `<ime>.dump.age` i `manifest.json`. Mape i datoteke su samo za vlasnika (0700 i 0600).

- **Bez šifriranja nema kopije.** Bez primatelja, ili s primateljem koji nije oblika `age1…`, naredba odbija rad s izlaznim kodom 2 prije nego što išta pokrene ili napiše. Izlaz `pg_dump` ide izravno u `age`, pa nešifrirana kopija nikad ne nastaje na disku.
- **Manifest** za svaku bazu bilježi SHA-256 i veličinu šifrirane datoteke, zadnju dbmate verziju (`max(version)` iz `schema_migrations`), izmjereno trajanje, a za cijeli skup vrijeme izrade i vrstu šifriranja.
- **Rok čuvanja.** Tek kad je novi skup potpun (sve baze i manifest), brišu se skupovi stariji od roka. Briše se samo mapa točno tog oblika imena, nikad druga datoteka. Neuspjela noć ne briše ništa staro, a nedovršeni novi skup briše se cijeli.
- **Lozinka** iz adrese baze (i iz `?password=`, dekodirana kao u libpq, pa `+` ostaje `+`) ide procesu samo kao `PGPASSWORD`, nikad u argumentima naredbe. Procesi dobivaju samo `PATH` i te varijable, pa nijedna `PG*` varijabla okoline ne može usmjeriti alat na drugi poslužitelj.
- **Ispis** je JSON s imenima, veličinama, hashevima i trajanjima, bez adresa i lozinki. Izlazni kodovi: 0 uspjeh, 1 kopija nije uspjela (skup je obrisan), 2 neupotrebljiva postavka (ništa nije pokrenuto).

## Kopija izvan servera (S3 u EU)

Daniel 29. 11. 2026.: kopije šifrirane s `age` idu na S3-kompatibilnu pohranu u EU, a privatni ključ je offline samo kod Daniela. Zato s poslužitelja izlaze samo šifrirane datoteke i manifest (imena, veličine, SHA-256, dbmate verzije).

Korak je dio `pnpm backup:create` i uključuje se samo varijablama okoline:

| Varijabla                             | Značenje                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------------------- |
| `DUCTURA_BACKUP_S3_ENDPOINT`          | `https://` ishodište S3-kompatibilne usluge, bez putanje, upita i korisnika (obavezno)   |
| `DUCTURA_BACKUP_S3_BUCKET`            | Ime bucketa (obavezno)                                                                   |
| `DUCTURA_BACKUP_S3_REGION`            | Regija potpisa SigV4, npr. `eu-central-1` (obavezno)                                     |
| `DUCTURA_BACKUP_S3_ACCESS_KEY_ID`     | Ključ pristupa (obavezno; tajna okoline, nikad u repou)                                  |
| `DUCTURA_BACKUP_S3_SECRET_ACCESS_KEY` | Tajni ključ (obavezno; tajna okoline, nikad u repou)                                     |
| `DUCTURA_BACKUP_S3_PREFIX`            | Prvi dio ključa objekata, jedan segment `[a-z0-9_-]` (zadano `ductura`)                  |
| `DUCTURA_BACKUP_S3_RETENTION_DAYS`    | Rok čuvanja kopija u bucketu, 1 do 3650 (zadano 30), neovisan o lokalnom roku, ili `off` |

- **Bez varijabli korak je isključen**, a ispis kaže `"offsite": "off"`. Ako je postavljena bilo koja, a neka obavezna nedostaje ili nije ispravna, naredba odbija rad s izlaznim kodom 2 prije nego što išta pokrene: `backup refused: s3_config_invalid (<imena varijabli>)`. Tipfeler zato nikad ne isključuje kopiju izvan servera tiho. Ispis navodi samo imena varijabli, nikad vrijednosti.
- **Samo `https://`.** Običan `http://` prihvaća se samo za ovo računalo (`127.0.0.1`, `localhost`, `[::1]`), za lažni S3 testova.
- **Raspored ključeva:** `<prefiks>/ductura-backup-GGGGMMDDTHHMMSSZ/<ime>.dump.age` i `.../manifest.json`. Zahtjevi su u obliku putanje (`/<bucket>/<ključ>`), potpisani s AWS Signature Version 4.
- **Prijenos.** Prije slanja svaka lokalna datoteka ponovno se uspoređuje s manifestom; datoteka koja se u međuvremenu promijenila ne šalje se (`checksum_mismatch`). Svaki PUT nosi potpisani SHA-256 sadržaja, pa pohrana sama odbija bajtove koji se razlikuju. Manifest ide zadnji: skup bez manifesta nije potpun. Odgovor 5xx ili mrežna greška ponavlja se do dva puta (nakon 1 s i 5 s), i kad veza pukne tijekom čitanja tijela (provjera, popis); 4xx se ne ponavlja. Jedan objekt smije imati najviše 5 GiB (`s3_object_too_large`), jer se ne koristi višedijelni prijenos.
- **Provjera nakon prijenosa.** Tek kad su svi objekti poslani, svaki se ponovno čita iz bucketa i uspoređuju mu se SHA-256 i veličina s manifestom (`s3_verify_failed` ako se razlikuju ili objekt nedostaje).
- **Rok čuvanja u bucketu.** Tek nakon uspješne provjere brišu se skupovi pod prefiksom stariji od `DUCTURA_BACKUP_S3_RETENTION_DAYS`. Briše se samo skup čije je ime točno oblika skupa, i u njemu samo `manifest.json` i `<ime>.dump.age`; novi skup, drugi prefiksi i druge datoteke (i u starom skupu) nikad. Neuspjela provjera ne briše ništa staro. Uz točno `off` (malim slovima, bez razmaka) naredba u bucketu ništa ne popisuje i ništa ne briše, a ispisuje jedan redak `backup offsite retention: off (left to the bucket's lifecycle rule)`; tada stare skupove briše pravilo životnog ciklusa bucketa, pa ključ ne treba pravo brisanja. Bez varijable ostaje zadanih 30 dana; svaka druga vrijednost (`OFF`, `none`, `-1`) odbija se s izlaznim kodom 2.
- **Izlazni kodovi.** Ako lokalni skup uspije, a kopija izvan servera ne, izlaz je 1 s `{"ok":false,"problem":"s3_…","set":"…","local":"kept"}`: lokalni skup ostaje cijel. Kodovi: `s3_upload_failed`, `s3_verify_failed`, `s3_retention_failed`, `s3_object_too_large`.

Ponovni prijenos postojećeg lokalnog skupa (npr. nakon noći s izlazom 1):

```
DUCTURA_BACKUP_S3_ENDPOINT=https://… DUCTURA_BACKUP_S3_BUCKET=… DUCTURA_BACKUP_S3_REGION=… \
DUCTURA_BACKUP_S3_ACCESS_KEY_ID=… DUCTURA_BACKUP_S3_SECRET_ACCESS_KEY=… \
pnpm backup:upload /srv/kopije/ductura-backup-20261129T031500Z
```

Izlaz 0 poslano i provjereno, 1 prijenos, provjera ili rok čuvanja nije uspio, 2 nema upotrebljive S3 postavke ili skupa (ništa nije poslano).

Za vraćanje iz bucketa preuzmi mapu skupa (sve `*.dump.age` i `manifest.json`) bilo kojim S3 klijentom u lokalnu mapu i nastavi postupkom „Vraćanje”; manifest i SHA-256 provjeravaju se kao i za lokalni skup.

Testovi: `server/backup/s3-offsite.test.ts` (postavke, prikrivanje ključeva, potpis prema objavljenom primjeru AWS-a i prema `@smithy/signature-v4`) i `scripts/operations/backup/offsite.integration.test.ts` (prijenos preko HTTP-a na lažni S3 `scripts/operations/backup/fake-s3.ts`, koji svaki potpis provjerava referentnom implementacijom i odbija tijelo različito od potpisanog SHA-256; provjera, ponavljanje, rok čuvanja sa stranicama popisa, kvarovi i cijela naredba `backup:create`). Stvarni račun i bucket nisu korišteni.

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

### Prilozi i proba cijelog rada (TEH-159)

```
DUCTURA_RESTORE_FILES_DIRECTORY=/srv/vraceni-prilozi \
DUCTURA_BACKUP_AGE_IDENTITY_FILE=/sigurno/mjesto/backup-key.txt \
pnpm backup:restore /srv/kopije/ductura-backup-20270102T031500Z files
```

Mapa mora biti prazna ili je naredba sama napravi (`files_target_not_empty`, izlaz 2). Prije raspakiravanja provjerava se SHA-256 svih dijelova, a nakon njega imena i broj datoteka; ako išta ne odgovara, mapa se isprazni i izlaz je 1. Skup bez priloga daje `files_not_in_set`.

Proba povrata vraća bazu `main` u praznu lokalnu bazu i priloge u privremenu mapu, zatim svaku datoteku koju redak navodi uspoređuje s veličinom i SHA-256 iz trenutka pohrane:

```
DUCTURA_RESTORE_URL=postgres://ductus:…@127.0.0.1:54329/proba_povrata \
DUCTURA_BACKUP_AGE_IDENTITY_FILE=/sigurno/mjesto/backup-key.txt \
pnpm backup:trial /srv/kopije/ductura-backup-20270102T031500Z
```

Ispisuje trajanje povrata baze i priloga, ukupno trajanje te broj provjerenih, promijenjenih, izgubljenih i nečitljivih datoteka. Izlaz 0: sve je kao pri pohrani. Izlaz 1: `refs` navodi prve sporne datoteke. Udaljena meta se uvijek odbija. Vraćeni prilozi se na kraju brišu, a baza ostaje za pregled; obriši je nakon probe.

Lokalno izmjereno 2. 1. 2027. s `age` i PostgreSQL 16 na izmišljenim podacima (200 datoteka, 36 MB): povrat baze 3,1 s, priloga 0,2 s, cijela proba 3,4 s. To nije procjena za produkciju.

### Udaljena meta (samo vlasnik, po ovom postupku)

Vraćanje u udaljenu bazu (staging ili, u nuždi, produkcija) radi samo Daniel. Agent to nikad ne radi.

1. Na upravljanoj bazi napravi novu praznu bazu; postojeću bazu nikad ne prepisuj.
2. Pokreni naredbu sa zastavicom `--remote` i potvrdom jednakom imenu ciljne baze, npr. `DUCTURA_RESTORE_CONFIRM=vracena_ductura`. Bez zastavice: `target_not_local`; bez potvrde ili s drugim imenom: `remote_not_confirmed`. Oboje izlaz 2, ništa nije pokrenuto.
3. Nakon vraćanja provjeri dbmate verziju iz ispisa prema `db/<ime>/migrations` i pokreni `pnpm db:migrate:<ime>` ako je kopija starija od koda.
4. Zapiši izmjereno trajanje i rezultat u zapis probe (RTO, §4.7).

## Noćno pokretanje (Render cron job)

`render.yaml` ima cron job `ductura-institution-backup`, a `render.staging.yaml` isti `ductura-institution-backup-staging` (iz `main`, bez automatske objave). Oba grade vlastitu sliku `infra/backup/Dockerfile`: Node, `postgresql-client-17` (isti glavni broj kao baze, `DUCTURA_PG_BIN_DIR=/usr/lib/postgresql/17/bin`), `age`, instalirane ovisnosti (ista instalacija kao web slika, s razvojnim paketima, jer `scripts/db` uvozi `dbmate`) te mape `server/` i `scripts/` bez testova. Naredba se ne pakira u jednu datoteku: modul bi tada dijelio isti `import.meta.url` s ostalim naredbama iz istih mapa i pokrenuo bi i njih. Slika radi kao korisnik `node`, a skup nastaje u `/tmp/ductura-backup`.

- **Raspored:** `15 2 * * *`. Render raspored tumači u UTC-u, pa je to 03:15 po zimskom i 04:15 po ljetnom vremenu u Zagrebu.
- **Uvijek izvan servera.** Cron job nema trajni disk, pa slika pokreće `backup.ts --require-offsite`. Bez postavke S3 naredba odbija rad prije nego što išta pokrene: `backup refused: offsite_missing (DUCTURA_BACKUP_S3_ENDPOINT and the rest)`, izlazni kod 2. Nepoznat argument također daje 2 (`argument_invalid`). Bez zastavice ponašanje je isto kao prije.
- **Varijable** (sve `sync: false`, upisuju se samo na cron job): `DUCTURA_BACKUP_AGE_RECIPIENT`, `DUCTURA_BACKUP_URL_MAIN`, `DUCTURA_BACKUP_URL_LOGS`, `DUCTURA_BACKUP_URL_LEGAL`, `DUCTURA_BACKUP_S3_ENDPOINT`, `DUCTURA_BACKUP_S3_BUCKET`, `DUCTURA_BACKUP_S3_REGION`, `DUCTURA_BACKUP_S3_ACCESS_KEY_ID`, `DUCTURA_BACKUP_S3_SECRET_ACCESS_KEY`, `DUCTURA_BACKUP_S3_PREFIX`, `DUCTURA_BACKUP_S3_RETENTION_DAYS`. `DUCTURA_BACKUP_DIR` i `DUCTURA_PG_BIN_DIR` postavlja slika. Cron job ne dobiva nijednu varijablu web usluge.
- **Neuspjeh:** izlaz 1 ili 2 Render bilježi kao neuspjelo pokretanje i šalje obavijest o neuspjehu, ako je uključena.

Testovi: `infra/backup/dockerfile.test.ts` (slika, instalacija kao kod web slike, verzija klijenta, korisnik, naredba; pokreće `CMD` bez postavki i traži jedan redak i izlaz 2, dakle nijedna druga naredba se ne pokreće) i `infra/backup/render-cron.test.ts` (oba cron joba, varijable iz koda, ništa od web usluge).

### Što Daniel postavlja ručno

Ništa od ovoga nije u repou i ništa nije postavljeno iz agenta:

1. **Primjena blueprinta** u Renderu (produkcija i staging zasebno), uz pregled razlike koju Render pokaže.
2. **Bucket u EU:** pravilo životnog ciklusa koje briše objekte pod prefiksom starije od **35 dana**, i zaključavanje objekata (object lock) s rokom usklađenim s tim pravilom.
3. **Token bucketa** koji smije samo čitati i pisati (PUT, GET, popis), bez brisanja, i samo na taj bucket.
4. **`DUCTURA_BACKUP_S3_RETENTION_DAYS=off`** na cron jobu, jer token ne smije brisati; brisanje radi pravilo iz koraka 2.
5. **Varijable cron joba** iz popisa gore, kao tajne okoline u Renderu.
6. **Prijava baze za kopiju:** uloga koja smije čitati sve tablice svake od triju baza, ne URL vlasnika koji Render prikazuje.
7. **Obavijest o neuspjehu** cron joba (e-pošta ili Slack, „samo neuspjesi”).
8. **Kopija priloga.** Cron job na Renderu ne vidi disk web usluge, pa danas kopira samo baze. Za priloge naredba `backup:create` s `DUCTURA_ATTACHMENT_DIRECTORY` mora raditi ondje gdje je mapa priloga. Gdje i kada, odluka je vlasnika; do nje prilozi na produkciji nemaju ovu kopiju.
9. **Prvo pokretanje** na stagingu (ručno, „Trigger run”) i provjera da je skup u bucketu.

## Dokaz vraćanja

`tests/db/backup-restore.integration.test.ts` (`pnpm test:database`, CI „Testovi migracija”) klonira svaku od triju baza lokalnog stoga (`CREATE DATABASE … TEMPLATE`), radi kopiju klonova stvarnim `pg_dump`, vraća svaku stvarnim `pg_restore` u svježu bazu i uspoređuje broj redaka i kontrolni zbroj (`md5` uređenih redaka) svake tablice. Drugi testovi u stogu ostavljaju retke koji krše provjereni strani ključ (upisane uz `session_replication_role = replica`). Vjerna kopija takve baze ne može se vratiti, i to je ispravno, pa test te retke briše samo iz klona i ispisuje njihov broj. Sam stog test ne dira. Izmjerena trajanja ispisuje kao JSON redak `measured: backup-restore`. Provjerava i da se udaljena meta bez potvrde odbija prije pokretanja ijednog procesa. CI nema `age`, pa test koristi ubačeni testni šifrator (AES-256-CTR sa slučajnim ključem); adapter `age` pokriva `server/backup/age-encryptor.test.ts` s lažnim pokretačem procesa, a PR prilaže lokalni prolaz sa stvarnim `age`.

Isti test u klon upisuje dva izmišljena priloga, kopira ih s bazama, vraća i uspoređuje s vraćenim retcima (`measured: backup-restore-files`).

**Povrat na drugi poslužitelj (M5-19).** Isti test vraća i kopiju baze `main` na drugi poslužitelj (lokalni klaster zapisnika, 54330), na kojem nema uloga iz baze `main`. Dok uloge ne postoje, vraćanje staje s `restore_failed` i u ciljnoj bazi ne ostaje nijedna tablica. Kad se naprave, sve tablice imaju isti broj redaka i isti kontrolni zbroj, a nastavnik i student čitaju istu ocjenu. Lokalno izmjereno 31. 12. 2026. na izmišljenim podacima (420 tablica, 1579 redaka, PostgreSQL 16): 1,8 s zajedno s izradom devet uloga. To nije procjena za produkciju, jer trajanje raste s količinom podataka.

Kopija ne nosi uloge, njihova članstva ni lozinke. Test radi samo uloge bez prijave; prijave web procesa i radnika na novom poslužitelju dodjeljuje vlasnik prije puštanja u rad.

## Što je vlasnikovo

- Par ključeva `age` (`age-keygen`) i čuvanje privatnog ključa izvan servera i izvan repoa.
- Račun i bucket S3-kompatibilne pohrane u EU, ključevi s pravom samo na taj bucket (PUT, GET, DELETE, popis) i postavljanje varijabli `DUCTURA_BACKUP_S3_*` kao tajni okoline. Provjera da su endpoint i regija stvarno u EU je vlasnikova; kod je ne može dokazati.
- Po želji zaključavanje objekata ili verzioniranje bucketa kao zaštita od brisanja istim ključem; tada rok čuvanja u bucketu treba uskladiti s pravilom zaključavanja.
- Primjena cron joba iz `render.yaml` i prvo stvarno pokretanje na stagingu (odlomak „Što Daniel postavlja ručno” gore). Raspoređivač `server/backup/scheduler.ts` se zasad ne spaja (V-6).
- Rok čuvanja: zadano 30 dana. Brisanje po roku (§4.7) potpuno je tek kad istekne i rok kopije, pa izbrisani podaci ostaju u kopijama najviše toliko dana.

## Otvoreno

- Vraćanje ponovno provjerava svaki strani ključ. Baza s retcima koji ga krše (moguće samo uz isključene okidače) ne može se vratiti: `restore_failed`, a cijela transakcija se poništava. Proba vraćanja zato otkriva i takvu štetu.

- §4.7 traži `age`, a DAN-1016 spominje ključ iz `server/external/keys`, gdje su samo potpisnici. Do Danielove odluke šifrira se s `age`.
- Višedijelni prijenos za objekte veće od 5 GiB nije napravljen.
- Cron job koji se nikad ne pokrene (obustavljen, neprimijenjen blueprint, kvar Rendera) ne javlja ništa: Render javlja samo neuspjelo pokretanje. Treba vanjska provjera da je najnoviji skup u bucketu mlađi od jednog dana.
- Na stagingu baza `ductus_legal` zasad ne postoji, a `DUCTURA_BACKUP_URL_LEGAL` je obavezan, pa cron job stagingu izlazi s kodom 2 dok se baza ne stvori.
- CI ne gradi sliku `infra/backup/Dockerfile` (za to treba izmjena u `.github/`); test provjerava njen sadržaj, ne gradnju.
- Prilozi se svaki put kopiraju cijeli, pa svaki sačuvani skup zauzima koliko i mapa priloga.
- Kopija bucketa (DAN-1017) i mjesečna proba s `ductus verify` (R-8, M10.Z2) nisu dio ovog postupka.
