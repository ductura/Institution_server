# server/evidence/daily-root

Potpisani dnevni korijen evidencije i njegov posao u rasporedu workera (SRV-1311; plan M3.9, B5; D-72 odlučen u D-209). Od M3.9-P05 posao sprema dnevnu kontrolnu točku kao potpisanu bilješku C2SP (format v2); zapisi v1 ostaju čitljivi.

## Što radi

### Format v2: potpisana bilješka (M3.9-P05; D-93; Ductus ADR 2026-11-02 §3 t. 3–4 i §5 t. 4)

- `checkpoint-note.ts`: tekst bilješke su točno tri retka sa LF-om (`<ishodište>`, `<tree_size>` dekadski bez vodećih nula, korijen u standardnom base64 s paddingom), bez proširenih redaka. Ključ potpisuje čisti Ed25519 nad točnim UTF-8 bajtovima teksta (bez prefiksa i SHA-256). Slijedi prazan redak i potpisni redak `— <ime> base64(keyID ‖ potpis)` (crtica U+2014), gdje je ime ishodište, a `keyID = SHA-256(UTF-8(ime) ‖ 0x0A ‖ 0x01 ‖ ključ32)[:4]`. Tekst dulji od 4096 B odbija se prije potpisa. Known-answer vektor je Ductusov `docs/backend/evidencija.md` §4.1 (redak 40 u `server/domain/forensics/golden-vectors/ductus-docs.txt`). Modul je ovdje, a ne u `server/domain/forensics`, jer forensics ide u preglednik i ne smije uvoziti `node:crypto`.
- `checkpoint.ts`: bilješka opisuje kumulativni dnevnik (D-93), ne stablo jednog dana: `tree_size` je broj svih unosa prihvaćenih prije kraja dana, a korijen je MTH nad njima redom cutovera (`acceptedAt`, pa UTF-8 bajtovi `receiptId`). Spremljeni oblik je JCS tekst `{ day, format: "ductura.evidence-daily-checkpoint.v2", note }`; `note` su bajtovi koje žig ISTR-2 koraka 3 pokriva (O-6(a)). `verifyDailyCheckpoint(record, entries, key, origin)` vraća `{ ok, treeSize, rootHash, unsignedDay }` ili zatvoreni kod (`DailyCheckpointProblem`: kodovi v1 te `origin_mismatch`, `signature_missing`). Potpis bilješke ne pokriva dan, pa se dan vraća samo kao `unsignedDay` (riječ zapisa); vezu bilješke s vremenom daje tek žig ISTR-2 koraka 3. Granica `MAX_DAILY_ROOT_ENTRIES` (1 000 000) vrijedi za unose prihvaćene toga dana, ne za cijeli dnevnik: `readCheckpointEntries` čita dnevnik bilo koje veličine (`readEvidenceLogEntries`), a `entries_malformed` daje tek kad je samog dana prihvaćeno više od milijun unosa (`dayWithinEntryBound`).
- `createDailyCheckpointService` / `dailyRootJob`: ishodište (`origin`) daje sastavljač i ovdje se nikad ne izvodi; neispravno je `origin_invalid`, predug tekst `note_too_large`, oboje prije potpisa. Čitač se zove za `[1970-01-01, kraj dana)`. Objekt je `v2/<ustanova>/evidence-daily-root/<sha256(format v2 ‖ LF ‖ dan)>.json`, drugi ključ od zapisa v1 istog dana, pa se v1 nikad ne prepisuje.

### Žig vremena dnevne kontrolne točke (ISTR-2 korak 3; D-72, D-209; ADR §5 t. 5, §7 t. 7–9)

- `timestamp.ts`: nakon što posao spremi kontrolnu točku (i kad je ona već spremljena, `existing`), `stampDailyCheckpoint` računa SHA-256 točnih UTF-8 bajtova cijele potpisane bilješke (`note`: tekst, prazan redak i potpisni redak; O-6 (a)) i šalje samo taj otisak portu žiga (`DailyTimeStamper`). Port je napisan ovdje jer `evidence` ne uvozi `external/tsa`; sastavljač mu predaje `createDailyTimeStamper` iz `server/external/tsa` (svaki TSA iz konfiguracije, ponovni pokušaji s novim jednokratnim brojem, O-4 (a)).
- Svaki valjan žig sprema se kao zaseban objekt `{ certificates, crls, day, format: "ductura.evidence-daily-timestamp.v1", noteSha256, revocationProblem, tsaId, tsr }` (JCS) pod `sha256(format ‖ LF ‖ dan ‖ LF ‖ tsaId)`: `tsr` je base64 odgovora TSA-a točno kako je primljen, `certificates` put od potpisnika do fiksiranog sidra, `crls` CRL-ovi tog puta iz trenutka žiga (O-5 (b)). Ako neki CRL nije dostupan ili nije ispravan, žig se ipak sprema, a `revocationProblem` nosi kod (`TSA_REVOCATION_*`) i diže se alarm `revocation_missing`. `decodeDailyTimeStamp` čita samo točan JCS tekst ispravnog zapisa.
- TSA bez valjanog žiga upisuje se s kodom razloga i brojem pokušaja u zapis praznine dana (`ductura.evidence-daily-timestamp-gap.v1`, ključ `sha256(format ‖ LF ‖ dan)`). Dan bez ijednog valjanog žiga diže alarm `no_time_stamp`, dan s barem jednim alarm `time_stamp_missing`; nijedno ne ruši posao (ADR §5 t. 5). Port koji baci grešku ili vrati neispravan ishod daje prazninu (`STAMPER_FAILED`, `STAMPER_OUTCOME_INVALID`), nikad spremljen žig. Alarm koji baci grešku ne ruši dan.
- Drugo izvođenje istog termina traži nove žigove, ali ključ dana i TSA-a već drži prvi žig: odgovor `conflict` znači „dan je već žigosan” i ništa se ne prepisuje. Posao pada samo kad pohrana odbije zapis ili nije dostupna (`storage_invalid`, `storage_unavailable`), pa raspored ponavlja termin.
- Dan bez novih unosa ima istu bilješku i isti potpis, a dobiva nov žig pod svojim danom (ADR §7 t. 9, O-2 (c)).
- Bez `timeStamps` (ili s `null`) posao samo sprema kontrolnu točku; probni prolaz nikad ne žigosava.

### Format v1 (SRV-1311; samo čitanje i fiksture)

- `dailyRootOf(entries)` računa Merkle korijen nad unosima evidencije jednog UTC dana postojećim stablom `evidence-log-merkle` (D-93, RFC 9162): list je `SHA-256(0x00 ‖ D)`, gdje je `D` 32-bajtni digest potvrde, a redoslijed je `acceptedAt` uzlazno pa UTF-8 bajtovi `receiptId`. Isti unosi daju isti korijen bez obzira na redoslijed kojim stignu. Dan bez unosa ima korijen praznog stabla (`SHA-256` bez bajtova).
- Zapis dana je `{ day, root, count, keyId, signature }` (`DailyRootRecord`). Potpis je čisti Ed25519 portom ključeva nad `UTF-8("ductura.evidence-daily-root.v1") ‖ LF ‖ JCS({ day, root, count, keyId })`, pa izmjena bilo kojeg od četiri polja ruši potpis. Spremljeni oblik je JCS tekst zapisa.
- `verifyDailyRoot(record, entries, publicKey)` vraća `{ ok: true }` ili zatvoreni kod (`DailyRootProblem`): izmijenjen unos daje `root_mismatch`, izbačen ili dodan `count_mismatch`, unos drugog dana `entry_outside_day`, krivi ključ `signature_invalid`. Potpis se provjerava prvi. Odgovor nikad ne sadrži ulazne podatke.
- `dailyRootJob(deps)` je posao `evidence_daily_root` jednom dnevno (termin od ponoći UTC). Termin koji počinje u ponoć dana D zatvara dan D-1. `candidates` (probni prolaz) samo broji unose; `execute` gradi bilješku v2, provjerava je ključem koji port navodi i tek onda sprema. Prazan dnevnik sprema `tree_size` 0 s korijenom praznog stabla i ne ruši posao. `createDailyRootService` (v1) ostaje samo za zapise i fiksture formata v1, jer ih prenosivi zapis predaje još nosi; nijedan posao više ne piše v1.
- Spremanje v1 išlo je kroz port `external/storage` (`putImmutable`) pod `v2/<ustanova>/evidence-daily-root/<sha256(format ‖ LF ‖ dan)>.json`: jedan objekt po danu, nikad prepisan. Drugo izvođenje istog termina daje iste bajtove i odgovor `existing`; drukčiji zapis za već spremljen dan je `daily_root_conflict` i ništa ne mijenja.

## Tko ga zove

Ulazna točka workera (planirana, VS-1b) registrira posao s `registerDailyRoot(registerScheduledJob, deps)` i predaje mu čitač unosa iz baze, potpisni port, pohranu i `timeStamps` (`createDailyTimeStamper(PILOT_TSA_CONFIG, pinnedTrustMaterial(), …)` iz `server/external/tsa` i alarm), kao `registerPurgeEndedSessions` u `server/session/purge-ended`. Dok posao nije na popisu `EXECUTE_ALLOWED` rasporeda (`server/database/queue/schedule`), raspored ga izvodi kao probni prolaz. Provjeru izvan mreže i baze radi CLI `scripts/evidence-verify` (`--root` za v1, `--checkpoint … --origin` za v2).

## Koje podatke dira

Samo objekte dnevnih korijena, žigova i praznina žiga u pohrani, kroz port `external/storage`. Bazu ne čita izravno: unose mu daje čitač (`DailyRootEntriesReader`) koji predaje sastavljač.

## Što izvozi

`createDailyCheckpointService`, `verifyDailyCheckpoint`, žig (`stampDailyCheckpoint`, `checkpointNoteDigest`, `encodeDailyTimeStamp`, `decodeDailyTimeStamp`, ključevi objekata, formati i tipovi porta), funkcije bilješke (`checkpointNoteText`, `checkpointNoteKeyId`, `signedCheckpointNote`, `parseSignedCheckpointNote`, `verifyCheckpointNote`), `createDailyRootService`, `dailyRootJob`, `registerDailyRoot`, `dailyRootDay`, `dailyRootObjectHash`, `DailyRootError`, `verifyDailyRoot`, `dailyRootOf`, `dailyRootPayload`, `dailyRootSigningInput`, `dailyRootPublicKey`, `encodeDailyRoot`, čitače zapisa i unosa, konstante (`DAILY_ROOT_FORMAT`, `DAILY_ROOT_JOB`, `DAILY_ROOT_EVERY_MS`, `DAILY_ROOT_OBJECT_GROUP`, `MAX_DAILY_ROOT_ENTRIES`, `MAX_DAILY_ROOT_RECORD_BYTES`, `DAY_MS`) i tipove (`index.ts`).

## Što ne smije uvoziti

Kao područje `evidence`: `domain` i tip porta `external/storage` (samo `import type`). Ne uvozi `external/keys` (potpisnik je opisan tipovima iz `domain`, `SigningKeyProvider` mu odgovara) ni mapu reda `server/database/queue` (oblik definicije posla je napisan ovdje, `registry-boundary.test.ts`).
