# server/evidence/archive-record

Podmapa područja `evidence` iz [karte servera](../../../docs/server-map.md): obnova dokaznog zapisa RFC 4998 (Evidence Record Syntax, ERS) za dugotrajno čuvanje dnevne kontrolne točke. Još nije montirana u worker, kao ni `daily-root`.

## Što radi

Dnevna kontrolna točka ima potpisanu bilješku (Ed25519) i žigove RFC 3161 nad SHA-256 bilješke (`../daily-root/timestamp.ts`). Oni vrijede samo dok drže SHA-256, Ed25519 i ECDSA P-256 poslužitelja žiga. Dokazni zapis RFC 4998 to produljuje: uz bilješku dana čuva se niz lanaca arhivskih žigova (ATS) koji se obnavljaju prije nego što se algoritam ili potvrda TSA-a slomi, pa dokaz ostaje provjerljiv i poslije, uključujući žigove s kasnijim PQ potpisima.

- Format, DER, hash-stablo i provjera su čista domena: `server/domain/pq/evidence-record-rfc4998.ts`. Ovdje je samo odluka i posao.
- `planEvidenceRecordRenewal(record, policy, now, lastGenTime)` je čista odluka: `none`, `timestamp` (obnova žiga, RFC 4998 §5.1: novi ATS u zadnjem lancu žigosa hash zadnjeg `timeStamp`) ili `hashtree` (obnova hash-stabla, §5.2: novi lanac s novim algoritmom, prvi ATS pokriva `H(sortirano(H(d), H(ATSSeq)))`). Obnova stabla ima prednost: kad je algoritam zadnjeg lanca na popisu `deprecatedHashAlgorithms` ili se razlikuje od `hashAlgorithm` iz politike. Žig se obnavlja kad je stariji od `maxTimestampAgeDays` ili kad je `now >= renewTimestampBefore` a zadnji žig je izdan prije te granice (inače bi se obnavljao svaki dan). `lastGenTime` daje port provjere žiga; nečitljivo vrijeme se obnavlja.
- `createEvidenceRecordRenewal(deps).renewDay(day, dataObjectHashes, signal)`: čita najnoviju verziju zapisa dana; ako je nema, stvara prvi zapis (jedan ATS nad hashom bilješke dana, bez reduciranog stabla). Inače provjerava spremljeni zapis u cijelosti, odlučuje, traži novi žig od porta, gradi novi zapis, kodira ga, ponovno dekodira i u cijelosti provjerava, pa tek onda sprema verziju n + 1. Verzija je nepromjenjiva: obnova nikad ne prepisuje raniju.
- Ishodi su zatvoreni: `created`, `renewed` (`timestamp` ili `hashtree`), `unchanged` ili `failed` s kodom `input_invalid`, `policy_invalid`, `aborted`, `store_unavailable`, `version_conflict`, `stored_record_invalid`, `stored_record_unverifiable`, `time_stamp_unavailable`, `renewal_unverifiable`. Alarm se diže za sve osim `input_invalid`, `policy_invalid` i `aborted`. Ništa ne baca, ni port ni alarm.
- Portovi su napisani u `renewal.ts` (`evidence` ne uvozi `external/tsa`): `timeStamper(digest, alg, signal)` vraća DER TimeStampToken, `verifyTimeStamp(token, digest, alg)` provjerava CMS i vraća `genTime` (domena ne čita CMS), `store.read(day)` vraća najvišu verziju ili `null`, `store.put(day, version, bytes)` vraća `stored` ili `existing`, a drukčije bajtove pod istom verzijom kodom `VERSION_CONFLICT`.

Spajanje (nije u ovoj mapi):

1. Pohrana verzija: zapis je objekt adresiran danom. Treba novu skupinu `evidence-archive-record` u `DAY_ADDRESSED_GROUPS` u `server/external/storage/port.ts`; ključ verzije je `sha256("ductura.evidence-archive-record.v1" ‖ LF ‖ dan ‖ LF ‖ verzija)`, a `store.read` traži od najviše dopuštene verzije prema dolje dok ne nađe objekt (`readDayAddressed`). Bajtovi su DER zapisa kakav daje `encodeEvidenceRecord`.
2. Posao: worker ga registrira prema obrascu `registerDailyRoot` (`../daily-root/job.ts`): raspored, `candidates` za probni prolaz, `execute` zove `renewDay` za svaki dan s unosom, s hashevima bilješke dana pod algoritmima koje zapis koristi. Dok posao nije na popisu `EXECUTE_ALLOWED` rasporeda, izvodi se kao probni prolaz.
3. `verifyTimeStamp` i `timeStamper` predaje sastavljač iz `server/external/tsa`.

## Tko ga zove

Samo `worker` (planirano, kao `daily-root`). Ništa ga još ne poziva.

## Koje podatke dira

Samo verzije dokaznog zapisa po danu u pohrani, kroz port `store` (planirano `DayAddressedObjectStore`). Bazu ne čita.

## Što izvozi

`createEvidenceRecordRenewal`, `planEvidenceRecordRenewal` i tipovi `EvidenceRecordPolicy`, `EvidenceRecordRenewalPlan`, `EvidenceRecordRenewalDeps`, `EvidenceRecordRenewal`, `EvidenceRecordRenewalOutcome`, `EvidenceRecordFailure`, `EvidenceRecordAlarm`, `EvidenceRecordStore`, `StoredEvidenceRecord`, `EvidenceRecordTimeStamper` (`index.ts`). Mapa se ne izvozi iz `server/evidence/index.ts`, kao ni `daily-root`.

## Što ne smije uvoziti

Kao područje `evidence`: samo `domain` (i `settings`, `log`, `metrics`, `database`, `external/storage` kroz njihov `index.ts`; ovdje se koristi samo `domain`). Ne uvozi `external/tsa` ni `external/keys`: portovi su tipovi u `renewal.ts`.

## Vrijeme provjere žiga (RFC 4998 §5.3)

Port `verifyTimeStamp` dobiva i trenutak `validAt` u kojem žig mora vrijediti: za zadnji arhivski žig to je sadašnji trenutak (`now` servisa), a za svaki raniji genTime sljedećeg. Lanac certifikata TSA-a, opoziv i algoritme port provjerava u tom trenutku, ne prema satu poziva. Zato žig kojem je certifikat istekao nakon što ga je obnova pokrila ostaje valjan, a obnova koja je zakasnila ne prolazi. Adapter porta (CMS, `external/tsa`) mora poštovati `validAt`.

## Valjana politika

`policy_invalid` vraća se kad ciljni `hashAlgorithm` nije poznat ili je i sam na popisu `deprecatedHashAlgorithms` (inače bi svako pokretanje otvorilo novi zastarjeli lanac), kad dob žiga nije pozitivna i kad `renewTimestampBefore` nije stvaran trenutak (strogo, bez prelijevanja dana). Plan nikad ne prelazi na algoritam kraćeg sažetka od onog koji zapis već ima.
