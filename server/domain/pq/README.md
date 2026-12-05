# server/domain/pq

Post-kvantna priprema dokaza (PQ-POTPISI, Daniel 4. 12. 2026.). Čiste funkcije bez I/O-a; uvozi `../json`, `../forensics` i `node:crypto` (ML-DSA-65 kroz Web Crypto iz `node:crypto`, SHA-2 i SHA-3). Zato nije u `forensics/`: zatvorenje uvoza provjere segmenta (`forensics/evidence-segment-v2.ts`) mora ostati bez Node modula, jer ista provjera radi u pregledniku.

## Što radi

- `hybrid-signature.ts`: hibridni potpis v1 (`ductura-hybrid-signature-v1`), `algorithm` je popis `["Ed25519", "ML-DSA-65"]`, a hibrid vrijedi samo ako prođu oba dijela. Ed25519 dio je stari `signature` potvrde nepromijenjen, pa stare potvrde i stari provjeritelji vrijede i dalje. `verifyReceiptSignatures` uz politiku `requireHybridFrom` odbija potvrdu bez hibrida potpisanu nakon uključivanja. Ugovor: [docs/contracts/hybrid-signature-v1.md](../../../docs/contracts/hybrid-signature-v1.md).
- `evidence-record-rfc4998.ts`: arhivski zapis dokaza po RFC 4998 (Evidence Record Syntax): reducirano hash-stablo, lanci arhivskih žigova, obnova žiga i obnova hash-stabla novijim algoritmom, strogi DER i provjera. Token žiga (CMS) provjerava port koji predaje pozivatelj; domena CMS ne parsira.

## Tko ga zove

`server/external/keys` (hibridni potpisnik), `server/evidence/archive-record` (obnova arhivskog zapisa).

## Koje podatke dira

Nikakve: ulaz su bajtovi i ključevi, izlaz rezultat sa zatvorenim kodom; ništa ne baca.

## Što izvozi

Sve kroz `index.ts`: tipove i provjere hibridnog potpisa (`HybridSignatureV1`, `isHybridSignatureV1`, `hybridPqSigningInput`, `verifyHybridSignature`, `verifyReceiptSignatures`, `decodeExactBase64Url`, `mlDsa65KeyFromSpki`) i arhivskog zapisa (`EvidenceRecord`, `buildArchiveTimeStampTree`, `rootOfReducedHashtree`, `encodeEvidenceRecord`, `decodeEvidenceRecord`, `verifyEvidenceRecord`, `addTimeStampRenewal`, `addHashTreeRenewal` i srodno).

## Što ne smije uvoziti

Ništa izvan `server/domain` osim `node:crypto` (`server/domain/index.test.ts`). `forensics/` ne smije uvoziti ovu mapu.
