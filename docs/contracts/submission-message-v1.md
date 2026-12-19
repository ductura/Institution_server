# Ugovor: poruka mentoru uz predaju (submission-message-v1)

ED-OGL-6-SRV (Ductus#2074 c.7825274188, LAB-EDITOR BLOK). API 1.385.0, aditivno uz `openapi/v1.json`; nova major ruta predaje uz postojeće v1 do v3, koje se ne mijenjaju.

## Ruta

- `POST /api/v1/submission/v4` (`submission.submit-fourth.post`), pristup `student_owner`.
- Tijelo (zatvoren objekt, najviše 32 KiB): `{ "documentId": "...", "revision": 1, "message": "..." | null }`; `message` smije izostati.
- Odgovori: kao v3 (200, 401, 403, 404, 409, 413, 422, 503, 409 `declaration_required`). U 200 tijelu uz `status`, `receipt` i `warnings` stoji `message`: spremljeni tekst ili `null`.

## Poruka

- Server vrijednost normalizira jednom: NFC, zatim `trim`. Izostala vrijednost, `null` i prazan niz nakon `trim` znače da poruke nema (`null`).
- Ostatak mora biti tekst dorade: 1 do 2000 kodnih točaka (`REVISION_TEXT_MAX`), barem jedan vidljiv znak, bez kontrolnih znakova osim novog reda i tabulatora, bez dvosmjernih kontrola i bez usamljenih surogata. Isto pravilo provjerava baza (`evidence.is_submission_message`, isto tijelo kao `collaboration.is_revision_text`; pgTAP `411` provjerava podudaranje). Sve ostalo je 422 `invalid` bez poziva baze.
- Ključ `kind` ne postoji; poslan je nepoznat ključ i odgovor je 422 `invalid` (vektor `invalid-kind`).
- Tekst poruke nikad se ne piše u dnevnik i nije dio greške.

## Evidencija

- Migracija `20261225410000_submission_message.sql`: tablica `evidence.submission_request_message` (jedan redak po zahtjevu predaje, samo dodavanje, RLS uključen i prisilan, bez prava uloga izvođenja) i preopterećenje `app.request_submission(text, bigint, text)` (SECURITY DEFINER, poziva ga samo `ductus_app`).
- Preopterećenje poziva nepromijenjeni klik `app.request_submission(text, bigint)` i u istoj transakciji uz novi zahtjev zapisuje poruku. Prvi klik veže: ponovljeni klik (`existing`) vraća poruku prvog klika i ne piše novu. Odbijen klik ne piše ništa.
- Ishod predaje (potvrda) nosi spremljenu poruku; potpisana potvrda (`receipt`) se ne mijenja.

## Predaja na pregled (`review_copy`)

Ne dodaje se. Slanje mentoru na pregled već pokriva `collaboration.revision-send.post` (`POST /api/v1/revision-send`, `server/contracts/routes/collaboration.ts:425-450`): tijelo `{documentId, message}` s istim pravilom teksta, zapis po krugu u `collaboration.revision_send` (migracija `20261220180000_collaboration_revision_send.sql`), odbijen na predanom radu i obavijest nastavniku (`institution.notify_revision_sent`, `20261221840000_notification_work_events.sql`). Predaja s potpisanom potvrdom ostaje konačna (PRODUCT §5).

## Poznate granice

- Nijedna nastavnička ruta još ne čita poruku predaje; čitanje je zaseban zadatak sa zapisom pristupa.
- Stanje, povijest i izvoz predaje poruku ne nose.
- Krug slanja na pregled traži otvoren zahtjev za doradu od prethodnog kruga; prvo slanje na pregled bez zahtjeva nastavnika i dalje je 409 `not_allowed`. Promjena toga je produktna odluka.
