# Prigovori na objavljenu procjenu (HTTP)

NF-N-PRIGOVOR-SRV (Ductus#2071). Port: `../../database/assessment-objections`, migracija 20261223040000.

- `GET /api/v1/works/{documentId}/assessment-objections`: student vlasnik ocjenskog rada čita do kada smije prigovoriti najnovijoj objavi (`window`, `null` prije prve objave) i svoje prigovore, najstarije prve.
- `POST /api/v1/works/{documentId}/assessment-objections`: student vlasnik prigovara najnovijoj objavi u roku fakulteta. Stara objava i drugi otvoreni prigovor su 409 `conflict`, istekao rok 409 `not_open`, tijelo izvan ugovora ili granica od 20 prigovora 422. Uspjeh 201 `{objection}`.
- `GET /api/v1/teacher/assignments/{assignmentId}/assessment-objections`: nastavnik rada čita prigovore radova koje predaje.
- `POST /api/v1/teacher/assignments/{assignmentId}/assessment-objections/{objectionId}/answer`: nastavnik rada odgovara jednom (`answered` ili `corrected` s kasnijom objavom istog rada); drugi odgovor je 409, tuđa objava 422.
- `GET /api/v1/institution/assessment-objection-trail`: administrator čita samo trag (podneseno, odgovoreno, ispravljeno), nikad tekst, studenta ni rad; tko nije administrator dobiva 403, nepoznat kursor 404, neispravan 422.
- Odnos odlučuje baza (C-23): tuđi rad, tuđi zadatak, neispravan i nepoznat identifikator daju isti 404. GET s druge stranice (`sec-fetch-site`) je 403 prije čitanja.
- Prigovor sam ništa ne mijenja (PRODUCT §11). Nijedna radnja zapisa nastave ne odgovara odgovoru na prigovor, pa se ne bilježi.
- Svaki JSON odgovor provjerava se prema ugovoru prije slanja; odgovor izvan ugovora je 503.
- Obavijesti o prigovoru su na `GET /api/v1/notifications/assessment-objections` (`../notifications`).
