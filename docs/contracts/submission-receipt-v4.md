# Potvrda o predaji v4: neprekinutost zapisa nije potvrđena

**Status: ugovor zadatka R-203** (`Risk: critical`). Predaja vrijedi i kad se zapis nastanka rada ne može potvrditi. Takva predaja dobiva vlastitu potpisanu potvrdu koja o zapisu ne tvrdi ništa što nije utvrđeno. Ugovor je aditivan: jedna nova ruta. Potvrde v2 i v3, njihovi reci i njihovi čitatelji ne mijenjaju se.

Kod:

- oblik i otisak `server/domain/forensics/submission-receipt-v4.ts`;
- migracija `db/main/migrations/20270102170000_submission_receipt_unconfirmed.sql`, pgTAP `db/main/tests/597-submission-receipt-unconfirmed.sql`;
- potpisivanje u pozadinskom procesu `server/evidence/submission-receipt-pass.ts`;
- ruta `student.submission-unconfirmed-receipt.get`: `server/contracts/routes/student.ts`, `server/database/my-unconfirmed-submission-receipt.ts`, `server/http/student-submission.ts`.

## Koju potvrdu predaja dobiva

| Provjera zapisa            | Potvrda                                          |
| -------------------------- | ------------------------------------------------ |
| još traje                  | nijedna; predaja i njezino vrijeme vrijede odmah |
| zapis pročitan u cijelosti | v2                                               |
| nepotpun ili nečitljiv     | v4                                               |

Vrstu određuje baza, a predaja ima najviše jednu potvrdu. Kad provjera trajno ne uspijeva, nakon ograničenog broja pokušaja zapis je nečitljiv, pa potvrda ne čeka zauvijek.

## Oblik

`SubmissionReceiptPayloadV4` ima polja potvrde v2 uz dvije razlike:

- `receiptSchema` je `ductus-submission-receipt-v4`, a `evidenceRecord` je `continuity_not_confirmed`. Vrijednost `with_gaps` tvrdila bi da su praznine utvrđene, a nisu.
- Nema polja `evidenceHeadSegmentHash`, jer bi upućivalo na zapis koji se nije mogao pročitati do kraja.

Otisak je SHA-256 nad JCS zapisom sadržaja. Potpisuje se 61 bajt: `ductus-submission-receipt-v4`, znak novog retka i 32 bajta otiska (Ed25519). Vrijeme potpisa daje baza.

## Ruta

| Ruta                                                                            | Operacija                                    | Odgovor 200                                      |
| ------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------ |
| `GET /api/v1/student/assignments/{assignmentId}/submission/unconfirmed-receipt` | `student.submission-unconfirmed-receipt.get` | `{ receipt: SignedSubmissionReceiptV4 \| null }` |

- `receipt` je `null` kad nema važeće predaje, kad provjera ili potpis još traje i kad predaja ima potvrdu iz `student.submission.get`.
- Odbijanja: bez žive sesije 401; tuđi, nepoznat i neispravan zadatak 404 (jedan odgovor, C-23); neočekivana pogreška 503.
- Poslužitelj šalje potvrdu samo ako pohranjeni tekst odgovara svojem otisku.

## Poznate granice

- `student.submission.get` za takvu predaju i dalje odgovara `ceka`; potvrdu v4 daje samo nova ruta.
- Predaja s potvrdom v4 nema kod potvrde, vremenski žig ni javnu provjeru potvrde.
- Povlačenje predaje upućuje na otisak potvrde v4 kao i na otisak potvrde v2.
