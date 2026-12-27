# Isključenje stavke iz izvještaja o radu v1

Zadatak: IZVJ-UKLONI-IZVOR-SRV `izvj-ukloni-izvor-srv` (Ductus#2074; Daniel 18. 12. 2026. „Može da, sve napravi”, c.7826641994 točka 3, iz SafeAssigna: „uklanjanje izvora s zapisom tko i zašto”). Status: **aditivno, unatrag kompatibilno** (API 1.395.0, migracija `20261226110000`). Ovisi o SRV-KARTA-RASPON (`work.origin-segments.*`) i SRV-1230 (`work.assistant-match.*`).

## Zašto

Nastavnik u izvještaju o radu vidi podrijetlo teksta (rasponi podrijetla) i podudaranja s odgovorom pomoćnika. Dio tih stavki je pošten i očekivan: predložak zadatka, studentov vlastiti raniji rad, citirani dio. Nastavnik ih treba moći isključiti iz izvještaja, uz obavezan razlog, a student mora vidjeti isti zapis.

## Postojeći mehanizmi

Prije novog mehanizma provjereno je što postoji:

- `institution.source_annotation` (SRV-PDF-CITAC): studentove privatne oznake na PDF-u izvora; nastavnik ih ne vidi, pa nisu sloj izvještaja.
- `institution.source_proof.removed_at` (SRV-ED-IZVOR-POTVRDA-UKLONI): student uklanja svoju potvrdu izvora; piše student, ne nastavnik, i ne odnosi se na izvještaj.
- `evidence.assistant_match_explanation`: studentovo objašnjenje nalaza; piše student, jednom, bez vraćanja.

Nijedan od njih nije nastavnikovo isključenje s razlogom i vraćanjem, pa je dodan novi sloj. Obrazac (tablice vlasnika evidencije, samo dodavanje, `app.origin_work_access`, isti odgovor za vlasnika i čitatelje) preuzet je od objašnjenja nalaza.

## Načela

- **Izvorni izvještaj se nikad ne mijenja.** `work.origin-segments.get` i `work.assistant-match.get` odgovaraju bajt za bajt kao prije. Isključenje je sloj iznad njih i imenuje svoju stavku.
- **Isključenje se nikad ne briše ni ne prepisuje.** Zapis tko (ime i uloga čitatelja u tom trenutku), kada i zašto ostaje zauvijek. Vraćanje je novi zapis uz isključenje (tko, kada, zašto); isključenje ostaje u popisu. Vraćena stavka smije se ponovno isključiti, kao novo isključenje.
- **Student vidi isti zapis** kao nastavnici: ista ruta, isti odgovor.
- **Bez postotka, pojasa rizika i ocjene.** Ugovor nema nijedan broj osim položaja stavke.
- **Pristup iz odnosa** (C-23): piše samo čitatelj rada (nastavnik kolegija, nastavnik seminarske grupe, mentor), nikad vlasnik i nikad sama uloga. Čitaju vlasnik i čitatelji.
- Identifikator računa nikad ne izlazi iz baze; izlazi ime koje je dao pružatelj identiteta (`null` kad ga nema) i uloga.

## Stavka (`target`)

Točno jedna vrsta:

- `{ kind: "origin_segment", revision, blockId, start, end }`: raspon zapisan za dokument rada u toj reviziji s točno tim blokom, početkom i krajem (kako ga daje `work.origin-segments.get`). Samo raspon bloka: raspon bilješke (`note`, [origin-segments-v1.md](origin-segments-v1.md)) se zasad ne isključuje i odbija se s `422`, a ne tiho ni kao da ga nema.
- `{ kind: "assistant_match", segmentRef, messageId }`: nalaz podudaranja rada s tim odlomkom i odgovorom. Dok je prekidač `assistantMatchEnabled` isključen, takva se isključenja ne pišu, ne vraćaju i ne čitaju (kao i sami nalazi).

## Razlog

`reason` iz zatvorenog popisa: `assignment_template` (predložak zadatka), `own_earlier_work` (studentov raniji rad), `quotation` (citirani dio), `other`. `text` je obavezan: 1 do 2000 znakova, NFC, ne prazan, bez kontrolnih znakova osim novog retka i tabulatora, bez dvosmjernih kontrola. Isto vrijedi za razlog vraćanja.

## Rute

- `GET /api/v1/works/{documentId}/report-exclusions` (`work.report-exclusions.get`, `owner_or_course_teacher`): `200 { exclusions: [ { exclusionId, target, reason, text, excludedBy: {name, role}, excludedAt, restoration: null | { text, restoredBy, restoredAt } } ] }`, redom kako su napravljena, najviše 1000.
- `POST /api/v1/works/{documentId}/report-exclusions` (`work.report-exclusions.post`, `course_teacher`): tijelo točno `{ target, reason, text }`, odgovor `201` s isključenjem. Stavka koja je već isključena i nije vraćena: `409`. Neispravno tijelo, raspon bilješke ili rad s 1000 isključenja: `422`.
- `POST /api/v1/works/{documentId}/report-exclusions/{exclusionId}/restore` (`work.report-exclusion-restore.post`, `course_teacher`): tijelo točno `{ text }`, odgovor `200` s isključenjem i vraćanjem. Već vraćeno: `409`; `exclusionId` koji nije UUID: `422`.

Vlasnik koji piše, tko nema odnos, tuđ, nepoznat ili neispravan rad i stavka ili isključenje koje ne postoji dobivaju isti `404`. Nastavničke rute pokriva i postavka druge faze prijave (`403 second_factor_required`).

## Baza

`evidence.report_exclusion` i `evidence.report_exclusion_restore` (vlasnik `ductus_evidence`, prisilni RLS, samo dodavanje okidačima, bez ovlasti za ijednu drugu ulogu). RPC-ovi `app.exclude_from_report`, `app.restore_to_report`, `app.report_exclusions` (samo `ductus_app`). Testovi: pgTAP `db/main/tests/420-report-exclusion.sql`, matrica `030` (1c4b, popis RPC-ova), `002`.

## Otvoreno

- Prikaz u WEB-u (sloj iznad izvještaja, gumb „Isključi iz izvještaja” s razlogom, povijest) je zaseban WEB zadatak nakon izvatka ugovora.
- Baze sličnosti s vanjskim izvorima nema (Daniel 18. 12.: ne tvrditi da postoji); kad je bude, nova vrsta stavke ide kao nova ruta ili verzija, ne kao novi član zatvorene unije.
