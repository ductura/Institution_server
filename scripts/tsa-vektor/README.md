# scripts/tsa-vektor

Provjera vektora žiga vremena RFC 3161 bez mreže, protiv porta `server/external/tsa` (ISTR-2, SRV-TSA-PORT-ISPRAVCI).

```sh
node scripts/tsa-vektor/index.ts <vektor.json>
```

## Format `istr-2-offline-vector-v1`

Jedan JSON objekt s točno ovim ključevima (svaki drugi ključ ili nedostatak ključa daje izlaz 2):

| Ključ               | Vrijednost                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `format`            | `"istr-2-offline-vector-v1"`                                                                                      |
| `note`              | bajtovi bilješke koja se žigosava, base64; TSA-u ide samo njihov SHA-256                                          |
| `nonce`             | jednokratni broj iz `newNonce`, 16 bajtova u malim heksadecimalnim znakovima                                      |
| `request`           | DER `TimeStampReq` kako je poslan, base64                                                                         |
| `response`          | DER `TimeStampResp` točno kako je primljen, base64                                                                |
| `anchorsPem`        | korijenski certifikati kojima se vjeruje (PEM)                                                                    |
| `foreignAnchorsPem` | tuđi korijenski certifikati: odgovor do njih ne smije voditi (PEM)                                                |
| `notBefore`         | početak prozora za `genTime` (UTC, `YYYY-MM-DDTHH:MM:SS[.sss]Z`), kao u klijentu: vrijeme slanja minus odstupanje |
| `notAfter`          | kraj prozora za `genTime`, vrijeme primitka plus odstupanje                                                       |

Base64 je standardni, s nadopunom i bez razmaka.

## Što se provjerava

1. Sidra se čitaju s `parseAnchorsPem` (koja koristi `parseCertificates`).
2. `request` mora biti bajt po bajt jednak `buildTimeStampRequest(SHA-256(note), nonce)`.
3. `response` ne smije biti veći od `MAX_RESPONSE_BYTES` (isto ograničenje kao klijent), a `verifyTimeStampResponse` ga mora prihvatiti.
4. Šest regresija mora pasti s točno ovim kodom:

| Regresija                 | Promjena                                            | Očekivani kod          |
| ------------------------- | --------------------------------------------------- | ---------------------- |
| `changed-note`            | jedan bajt bilješke je drukčiji                     | `TSA_IMPRINT_MISMATCH` |
| `wrong-nonce`             | očekuje se jednokratni broj drukčiji u jednom bajtu | `TSA_NONCE_MISMATCH`   |
| `gen-time-outside-window` | prozor počinje sekundu nakon `genTime`              | `TSA_GEN_TIME`         |
| `trailing-bytes`          | jedan bajt viška iza odgovora                       | `TSA_MALFORMED`        |
| `truncated-der`           | odgovor bez zadnjeg bajta                           | `TSA_MALFORMED`        |
| `foreign-anchor`          | vjeruje se samo `foreignAnchorsPem`                 | `TSA_CHAIN`            |

## Izlaz

- **0**: vektor je ispravan i svih šest regresija je odbijeno s očekivanim kodom (stdout).
- **1**: vektor nije ispravan (`NEISPRAVNO: anchors|request|response <razlog>`) ili neka regresija nije odbijena kako treba (`NEISPRAVNO: regresija.`), na stderr.
- **2**: krivi argumenti, datoteka se ne može pročitati, veća je od 1 MiB, nije JSON ili nije vektor formata v1.

## Odakle vektori

Testovi (`vector.integration.test.ts`) vektor svaki put grade lažnim TSA-om iz `@ductura/test-fakes/tsa` nad izmišljenom bilješkom; u repou nema snimki stvarnih TSA-ova. Korijenski certifikati DigiCerta i Sectiga nisu ovdje: dolaze uz korak 3 iz neovisno provjerenog izvora (O-3). Skripta ne otvara mrežnu vezu.
