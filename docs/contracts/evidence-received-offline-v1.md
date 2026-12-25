# Oznaka „primljeno naknadno (offline)” po odsječku v1

Zadatak: SRV-OFFLINE-OZNAKA `srv-offline-oznaka` (Ductus#2074, nalog c.7672965816; odluka orkestratora 13. 12. 2026. po Danielovu „ti odluči”, pitanje c.7670335051, t. 2). Status: **aditivno, bez promjene formata i bez nove rute**. Migracija `20261223800000_segment_received_offline`.

## Zašto

Ductus `docs/PRODUCT.md` §5 pr. 10 (C-15): „Offline zapis ostaje označen kao offline i nakon sinkronizacije.” Oznaku izvodi poslužitelj sam. WEB je ne šalje, pa je klijent ne može ni krivo postaviti ni izostaviti.

## Što se ne mijenja

- Format odsječka (v2, v3, v4), njegov opisnik, hash i lanac te potvrda v2 i njezin potpis ostaju bajt za bajt isti (odluka vlasnika 11. 10. 2026., #87 c.6108404647 t. 2).
- Nijedna funkcija `evidence.commit` (`app.commit_evidence_segment` i dr.), tablica ni redak se ne mijenjaju. Poslužitelj pri primitku već bilježi oba vremena koja oznaka treba.

## Pravilo

| Vrijeme          | Izvor                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| vrijeme zapisa   | `observedEndedAt` iz opisnika odsječka: cijela minuta (D-24) u kojoj je odsječak zatvoren na uređaju |
| vrijeme primitka | `evidence.segment.accepted_at`: sat poslužitelja pri primitku `evidence.commit`                      |

Odsječak je **primljen naknadno (offline)** kad je `accepted_at − observedEndedAt` **strogo veće od 5 minuta**. Točno 5 minuta nije oznaka.

**Prag: 5 minuta** (`RECEIVED_OFFLINE_THRESHOLD_MS = 300000` u `server/domain/evidence/received-offline.ts`; ista vrijednost upisana je u pogled). Obrazloženje: odsječak se zatvara unutar 30 s (D-24), a ponovno slanje ide najviše 30 s razmaka (`MAX_BACKOFF_MS`). Kad su oba vremena zaokružena na minutu, odsječak poslan uz vezu stiže unutar dvije minute. Pet minuta ostavlja mjesta sporom pražnjenju reda i označava samo odsječak koji je čekao vezu.

Rubni slučajevi:

- sat uređaja ispred poslužitelja (negativna razlika): nema oznake;
- sat uređaja zaostaje više od praga: odsječak poslan uz vezu dobiva oznaku. Oznaka zato govori o prijenosu, a ne o studentu;
- vrijeme koje nedostaje ili se ne može pročitati: nema oznake (oznaka se ne izmišlja).

## Pogled `evidence.segment_arrival`

Izvedeno polje postoji samo u poslužiteljskom pogledu dokaza, nikad kao spremljena vrijednost:

```
evidence.segment_arrival (
  segment_id, evidence_package_id, institution_id, document_id, principal_id,
  sequence_from, sequence_to, accepted_at,
  received_offline boolean   -- izvedeno, uvijek true ili false
)
```

- `security_invoker` i `security_barrier`: čitatelj vidi točno one odsječke koje mu daje RLS tablice `evidence.segment` (`ductus_app`: vlastita ustanova i vlastiti principal). Pogled ne dodaje čitatelja ni pravo (C-23).
- `SELECT` ima samo `ductus_app`, kao i za `evidence.segment`. Pisanje kroz pogled nije dopušteno.
- Pogled ne izlaže kašnjenje, opisnik ni sadržaj odsječka.

## Granice (PRODUCT §5)

- Oznaka je samo da ili ne o prijenosu. Iz vremena se ne računa ni ne izlaže trajanje, brzina, stanka ni bilo kakva mjera (pr. 4).
- Nema procjene ponašanja studenta. Oznaka ne blokira, ne ulazi u ocjenu i ne rangira.

## U reprodukciji (R-132, R-169; API 1.457.0)

`evidence.replay.post` uz svaki odsječak stranice daje `arrivals[segmentHash] = { receivedAt, late }`: cijelu UTC minutu primitka i istu oznaku. Vrijeme uređaja već je u odsječku. Migracije nema; retci su oni iz `app.read_replay_sessions`, s istim čitateljima i istim rezom predaje.

- Minuta primitka je odrezana, pa se primitak unutar pete minute računa kao kasan. Razlika prema pogledu postoji samo za primitak točno na početku te minute.
- Odgovor ne nosi kašnjenje, a redoslijed ostaje onaj iz lanca. Vlasnik i nastavnik dobivaju isto.
- Odsječak bez retka primitka ruši cijelu stranicu (`503` ili `409 record_changed`), nikad ne daje nepotpun odgovor.
