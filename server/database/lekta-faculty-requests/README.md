# Lektina lista čekanja („zatraži svoj fakultet”)

Port zahtjeva ustanove za Lektu (SRV-LEKTA-ZAHTJEV-USTANOVE; migracija `20261223340000_lekta_faculty_request.sql`; ugovor `docs/contracts/lekta-faculty-request-v1.md`).

`createLektaFacultyRequests(withActor)` daje dva poziva, svaki u jednoj transakciji kroz RPC, nikad izravno u tablicu:

- `send(token, { facultyName, studyName })`: bilo koji prijavljeni račun šalje naziv fakulteta i, po želji, studija; najviše tri zahtjeva po računu u jednom danu (UTC);
- `list(token)`: administrator aplikacije čita popis grupiran po nazivu, najtraženiji prvi.

Zahtjev čuva samo dva naziva i dan; nema stupca za račun, ustanovu, e-poštu ni vrijeme. Ishodi su vrijednosti, ne iznimke: ZD401 `unauthorized`; ZD403 `forbidden` (popis); ZD422 `invalid_input`; ZD429 `too_many_attempts`; sve ostalo se baca. Ovlasti u bazi: `db/main/tests/352-lekta-faculty-request.sql`; testovi porta: `lekta-faculty-requests.test.ts`.
