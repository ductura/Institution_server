# Radnik

Pozadinski proces Ducture (ARCHITECTURE §2: web i radnik dijele module, a svaki ima svoj sastavljač). Prvi dio je potpis potvrda koje čekaju potpis (`signing/`, SRV-1502, plan M3.2, B-9, D-210), drugi upis kontrolnih točaka rekonstrukcije (`reconstruction/`, F4-PM2-R02, plan M3.3, B-12).

## Što radi

- `signing/`: radnik koji potpisuje potvrde u stanju `pending_signature` (protokol 2, odgovor `202 pending_signature`) i oporavlja one koje je ostavio radnik koji je pao usred potpisa. Prvi prolaz nakon pokretanja obuhvaća svaku takvu potvrdu, zatim prolaz svakih `intervalMs`. Svaki prolaz piše jedan strukturirani zapis s brojem potvrda koje još čekaju potpis.
- Potpis iste potvrde uvijek su isti bajtovi (Ed25519 je deterministički, ulaz potpisa određuje spremljeni tekst), a spremište čuva prvi potpis (`already_signed` za svaki sljedeći), pa ponovljeni prolaz nakon pada nikad ne daje drugu potvrdu.
- `reconstruction/`: radnik koji svakih `intervalMs` pita bazu koji paketi imaju lanac dug barem jedan interval (50 odsječaka) bez kontrolne točke na najnovijoj dospjeloj reviziji i za svaki poziva `createPackageCheckpointRecorder` (`server/evidence/reconstruction/`): čita lanac i objekte odsječaka, provjerava ih prema glavi paketa pa tek onda `recordDueCheckpoints`. Prolaz ide po ID-u paketa, najviše `maxPackages` po prolazu, i piše jedan zapis (`worker.reconstruction_checkpoints.pass`) samo s brojevima. Baza (RPC `app.worker_packages_due_checkpoints`, `app.worker_package_chain`, migracija `20261220370000`) vraća samo ID paketa, ustanovu, broj odsječaka, hasheve i početni tekst.
- `daily-root/` (EVID-DNEVNI-ZIG): radnik koji svakih `intervalMs` (zadano sat) izvodi posao dnevne kontrolne točke (`server/evidence/daily-root`) za termin od zadnje ponoći UTC, koji zatvara dan prije. Posao je idempotentan: drugo izvođenje termina nalazi spremljenu bilješku i ranije žigove, pa zove samo TSA-ove koji još nemaju žig. Kad su bilješka i žig svakog TSA-a spremljeni, termin je gotov i kasniji prolazi istog termina posao ne izvode. Svaki prolaz zatim provjerava ima li dan koji je počeo prije 26 sati barem jedan spremljen i čitljiv žig; ako nema, piše zapis greške `worker.daily_root.time_stamp_overdue` (zapis kad žig izostane). Provjera čita pohranu, ne memoriju procesa, pa vrijedi i nakon ponovnog pokretanja i kad posao uopće nije radio. Bez ishodišta (`WORKER_DAILY_ROOT_ORIGIN`), potpisnika koji daje javni ključ, pohrane adresirane danom ili TSA-ova posao se ne izvodi i prolaz piše `worker.daily_root.not_configured` s imenima onoga što nedostaje.
- `submission-verdict/`: radnik koji nakon predaje (ruta predaje ostaje sinkrona i nepromijenjena) još jednom rekonstruira predanu reviziju istim provjerama kao ruta i traži od baze da zabilježi presudu (`verified` ili `mismatch`); presudu daje baza usporedbom hasheva, nikad radnik. Prolaz piše jedan zapis samo s brojevima; nedostupna pohrana ili ključevi ne bilježe presudu pa se predaja pokušava u sljedećem prolazu (F4-PM2-R01). Student presudu čita na `GET /api/v1/student/assignments/{assignmentId}/submission-reconstruction`.
- `chain-check/` (EVID-ULOGE-BAZE): noćna provjera lanaca. Jednom dnevno, za termin koji počinje u ponoć UTC, pita glavnu bazu (`app.worker_record_chain_check`, migracija `20261221660000`: razdvojenost vlasnika evidencije od prijava procesa i lanac odsječaka i potvrda svakog paketa; broj nalaza po vrsti ostaje zapisan u `evidence.chain_check`) i, ako radnik ima prijavu čitača baze zapisa (`LOGS_READER_DATABASE_URL`), bazu zapisa (`log_chain_verify`, `log_owner_separation_problems`, migracija zapisa `20261118030000`). Budi se svakih sat vremena; termin je gotov kad su odgovorile sve postavljene provjere. Jedan zapis po terminu, samo brojevi: `worker.chain_check.pass`, `worker.chain_check.alarm` (razina `error`, uzbuna kad je ijedan broj veći od nule) ili `worker.chain_check.unavailable` (provjera nije odgovorila, ponavlja se pri sljedećem buđenju). Nakon 24 uzastopna buđenja bez odgovora (dan, uz zadani interval), i zatim nakon svaka sljedeća 24, piše `worker.chain_check.stalled` razine `error`, da provjera koja stalno ne odgovara (npr. istek `statement_timeout` bazena) ne ostane samo upozorenje.

## Tko ga zove

Proces radnika (F4-PM2-R01B): `server/worker-main.ts` (izlaz `dist/worker.js`, `pnpm build`) pokreće sastavljač `server/http/worker-composition.ts` (`createWorkerProcess`), koji gradi sve radnike nad jednim poolom, jednim potpisnikom i jednom pohranom. Šesti radnik, izvoz podataka studenta (PRAVO-IZVOZ-STUDENT), živi u `server/downloads/student-data-export` (ovo područje ne smije uvoziti `downloads`), a sastavljač ga gradi uz ostale. Web proces (`server/server.ts`) ne gradi i ne pokreće radnika (D-71, D-102).

## Pokretanje procesa

`node --disallow-code-generation-from-strings dist/worker.js`. Konfiguracija samo iz okoline, bez zadanih vrijednosti i bez tajni u repou:

- `WORKER_DATABASE_URL`: prijava `ductus_worker` (uloga iz migracije `20261003210000_roles.sql`), pool `worker` u `server/database/registry.ts`; nikad prijava web procesa.
- `WORKER_EVIDENCE_DOMAIN_ID`: UUID dokazne domene koju proces poslužuje (konfiguracija, nikad polje zahtjeva).
- `WORKER_DAILY_ROOT_ORIGIN` (neobavezno): ishodište dnevnika ustanove (Ductus ADR 2026-11-02 §3 t. 3). Dok ga operater ne postavi, dnevna kontrolna točka se ne gradi, TSA-ovi se ne zovu, a radnik piše `not_configured` i zapis kad žig izostane. Neispravna vrijednost odbija pokretanje.
- `WORKER_ANCHOR_PUBLISH_URL`, `WORKER_ANCHOR_PUBLISH_TOKEN`, `WORKER_ANCHOR_WITNESSES` (neobavezno, EVID-JAVNO-SIDRO): odredište objave dnevne kontrolne točke izvan naše infrastrukture, token za njega i svjedoci (`server/external/anchor`). Otvara ih vlasnik; dok adresa nije postavljena ništa se ne objavljuje i nijedan svjedok se ne pita. Neispravna vrijednost odbija pokretanje, a zapis navodi samo ime problema. Neuspjela objava je upozorenje `worker.daily_root.anchor_alarm` i termin ostaje otvoren do sljedećeg prolaza; svjedok bez valjanog supotpisa je isto upozorenje, ali ne drži termin otvorenim.
- `APP_ORIGIN` (neobavezno): ishodište ustanove za QR u PDF-u potvrde u izvozu podataka studenta; bez njega radnik izvoza piše `not_configured`. Neispravna vrijednost odbija pokretanje.
- `DUCTURA_STUDENT_DATA_EXPORT_DIRECTORY` (neobavezno izvan razvoja i testa): mapa paketa izvoza, ista kao u web procesu; bez nje radnik izvoza piše `not_configured`.
- Potpisnik i pohrana kao u web procesu (`DUCTUS_KMS_*`, `EVIDENCE_STORAGE_DOMAINS`, razvojni potpisnik samo u razvoju i testu; `server/http/evidence-deps.ts`).

Pogrešna konfiguracija: jedan zapis `startup.refused` po varijabli (bez vrijednosti) i izlaz 78 (EX_CONFIG). SIGTERM ili SIGINT: nijedan novi prolaz, svaki radnik čeka prolaz koji je u tijeku, pool se zatvara, izlaz 0; što ostane do `SHUTDOWN_GRACE_MS` izlazi s 1. Produkcijsku tajnu i okruženje postavlja vlasnik pri deployu; ovaj proces nije u `render.yaml`.

Čitanje dokumenta paketa za kontrolne točke: shema dokumenta 1 (ili bez navedene) s koracima izmjene v1, kao predaja; paket druge sheme ostaje netaknut (`unsupported_document`).

## Koje podatke dira

Ništa izravno. Čita i piše samo kroz portove `database` (red potvrda, ključevi domene, upis potpisa, objekt odsječka, sve pod prijavom `ductus_worker`), `evidence` (provjera objekta, potpis jedne potvrde, prolaz) i `external/storage` (HEAD objekta). Zapis prolaza sadrži samo brojeve, nikad ID ni tekst potvrde.

## Što izvozi

`createReconstructionWorker` (uz `DEFAULT_RECONSTRUCTION_WORKER_CONFIG`, imena događaja i tipove), `createReceiptSigningWorker`, `DEFAULT_RECEIPT_SIGNING_CONFIG`, granice konfiguracije, imena događaja zapisa (`RECEIPT_SIGNING_PASS_EVENT`, `RECEIPT_SIGNING_FAILED_EVENT`), `passFields` i tipove. Iz `chain-check/`: `createChainCheckWorker`, `chainCheckSlot`, granice intervala, imena događaja (`CHAIN_CHECK_PASS_EVENT`, `CHAIN_CHECK_ALARM_EVENT`, `CHAIN_CHECK_UNAVAILABLE_EVENT`, `CHAIN_CHECK_STALLED_EVENT`), granice `stallAfter` i tipove portova.

## Što ne smije uvoziti

Ništa osim `log`, `database`, `evidence` i `external/storage` (port žiga `external/tsa` predaje sastavljač) (docs/server-map.md §2), i to samo tipove iz `external/storage`. Ključ potpisa ne čita iz okoline ni datoteke: dobiva ga kao port potpisa, u testovima uvijek lažni.
