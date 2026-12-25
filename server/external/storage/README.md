# server/external/storage

Pohrana objekata dokaza (S3), karta: [docs/server-map.md](../../../docs/server-map.md). Objekt je adresiran hashom (`v2/<ustanova>/<paket>/<hash>.json`, BACKEND 4.1) i nikad se ne prepisuje; svaka ustanova ima svoju domenu pohrane (bucket), a `storageRef` nosi samo oznaku domene i ključ, nikad endpoint ni bucket.

Preneseno iz Ductusa `src/adapters/evidence` (`d52a92c3`, S-0.19, DAN-732) bez promjene logike; promijenjeni su uvozi, `interface` u `type` (pravilo 4 u [docs/CODE_STYLE.md](../../../docs/CODE_STYLE.md)) i nekoliko izraza koje traži strožji `tsconfig.json` ovog repoa (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).

- `port.ts`: port pohrane iz Ductus `src/application/ports` (samo dio za pohranu): `EvidencePayloadStore`, `EvidencePayloadLocator`, `InstitutionEvidencePayloadReader`, `EvidencePayloadReader`, `EvidencePayloadPresence` i `bindPayloadReader`.
- `evidence-storage-config.ts`: `loadEvidenceStorageConfig`, domene pohrane iz `EVIDENCE_STORAGE_DOMAINS`; greške imenuju varijablu, nikad vrijednost.
- `s3-signature.ts`: AWS SigV4 potpis zahtjeva i zapečaćeni ključevi (`S3SecretCredentials`).
- `s3-evidence-payload-store.ts`: `S3EvidencePayloadStore`, samo `GET`, `HEAD` i uvjetni `PUT` (bez brisanja i višedijelnog prijenosa), provjera identiteta bucketa.
- `institution-routed-payload-store.ts`: `InstitutionRoutedPayloadStore`, usmjerava ustanovu na njezinu domenu; bez domene odgovara `unavailable`, nikad tuđom domenom.
- `read-gate.ts` (IP-17): jedna granica istodobnih čitanja objekata za cijeli proces (`PROCESS_EVIDENCE_READS`, 64), zajednička svim usmjerivačima u procesu. Slobodno mjesto dobiva rad s najmanje čitanja u tijeku, pa dugačak rad ne zadržava ostale. Rok čitanja počinje tek kad čitanje dobije mjesto. Granica broji čitanja u tijeku, a ne pročitane objekte koje obrada još nije preuzela (najviše 32 po lancu).
- `day-addressed-key.ts` (ISTR-2-K3-POHRANA, odluka (a) c.7288707324): zapisi adresirani danom, zatvoren popis grupa (`evidence-daily-root`; `evidence-submission-timestamp` za žigove potvrda predaje i njihove praznine, EVID-ZIG-PREDAJE). Ključ `v2/<ustanova>/<grupa>/<dayKey>.json`, gdje je `dayKey` SHA-256 koji pozivatelj izvodi iz formata i dana (i TSA-a), pa se ne uspoređuje s bajtovima. `putDayAddressed` piše uvjetnim `PUT`-om (`If-None-Match: *`) s kontrolnim zbrojem SHA-256 i provjerom odjeka, kao `putImmutable`; `readDayAddressed` čita uz `x-amz-checksum-mode: ENABLED` i vraća `found` samo kad je SHA-256 pročitanih bajtova jednak zbroju iz metapodataka objekta.
- `in-memory-evidence-payload-store.ts`: zamjena u memoriji za testove i `test-server`.
- `index.ts`: javno sučelje mape.

Pravila ključa (`evidenceObjectKey`, `evidenceStorageRef`, provjere id-ova) su čista pravila u `server/domain/evidence/object-key.ts`. Mapa uvozi samo `domain` i `node:`. Područja osim `http` uvoze je samo s `import type`. `@smithy/signature-v4` je samo razvojna ovisnost za test usporedbe potpisa.
