# Hibridni potpis v1 (`ductura-hybrid-signature-v1`)

Zadatak PQ-POTPISI (Daniel 4. 12. 2026.): post-kvantna priprema potpisa potvrda i dokaza. Ugovor API-ja 1.241.0 (minor, aditivno).

## Oblik

Uz postojeće polje `signature` (Ed25519, nepromijenjeno) potvrda predaje (`SignedSubmissionReceipt`) i potvrda dokaza (`SignedEvidenceReceiptV2`) smiju nositi neobavezno polje `hybridSignature`:

```json
{
  "hybridSchema": "ductura-hybrid-signature-v1",
  "algorithm": ["Ed25519", "ML-DSA-65"],
  "components": [
    {
      "algorithm": "Ed25519",
      "keyId": "…",
      "keyVersion": "…",
      "signatureEncoding": "raw",
      "signatureBase64Url": "<86 znakova>"
    },
    {
      "algorithm": "ML-DSA-65",
      "keyId": "…",
      "keyVersion": "…",
      "signatureEncoding": "raw",
      "signatureBase64Url": "<4412 znakova>"
    }
  ]
}
```

- `algorithm` je popis svih algoritama koji moraju proći provjeru, točno ovim redom. `components` ima po jednu omotnicu za svaki algoritam, istim redom.
- Ed25519 dio je bajt za bajt isto što i `signature` iste potvrde i potpisuje istu poruku kao dosad. Provjeritelj koji zna samo Ed25519 radi kao prije.
- ML-DSA-65 (FIPS 204, potpis 3309 bajtova, javni ključ SPKI DER 1974 bajta, OID 2.16.840.1.101.3.4.3.18) potpisuje poruku s prefiksom: `ductura-hybrid-signature-v1`, novi redak, JCS popisa `["Ed25519","ML-DSA-65"]`, novi redak, zatim poruka nepromijenjena. FIPS 204 kontekst je prazan, jer AWS KMS (`ML_DSA_SHAKE_256`, `RAW`) drugi ne podržava.

## Provjera

`verifyReceiptSignatures` u `server/domain/forensics/hybrid-signature.ts`:

1. Hibrid je valjan samo ako prođu oba dijela (I, nikad ILI), svaki s ključem koji imenuje (`keyId`, `keyVersion`).
2. Ed25519 dio hibrida mora biti jednak polju `signature` (JCS); inače `legacy_mismatch`.
3. Potvrda bez hibrida valjana je samo ako je potpisana prije `requireHybridFrom`. Dok je `requireHybridFrom` `null`, sve dosadašnje potvrde ostaju valjane. Time se zatvara uklanjanje ML-DSA dijela nakon uključivanja.
4. Ključ Ed25519 provjerava se kao u provjeritelju potvrda (zdrava točka, kanonski potpis); ML-DSA ključ samo kao SPKI s točnim OID-om i duljinom.

## Potpisnici

`server/external/keys`: `createHybridSigner({ classical, pq })` potpisuje oba dijela i prije predaje provjerava hibrid istim provjeriteljem; `DevelopmentMlDsaSigningKeyProvider` (samo razvoj i test) i `AwsKmsMlDsaSigningKeyProvider` (ključ `ML_DSA_65` u AWS KMS-u, popis povjerenja verzija ključa kao kod Ed25519).

## Što još nije uključeno

Poslužitelj zasad ne šalje `hybridSignature`: pohrana hibridnog potpisa i ML-DSA ključeva u registru `evidence.signing_key` traži migraciju i promjenu RPC-a (zaseban zadatak, nova prava traže Danielovo ODOBRENO). Klijent mora polje prihvatiti i kad ga nema.
