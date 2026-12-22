# Prilozi istraživanja

Port priloga istraživanja uz rad (SRV-PRILOZI-ISTR; migracija `20261222230000_research_attachment.sql`, pgTAP `db/main/tests/341-research-attachment.sql` i retci u `030-institution-access-matrix.sql`). Datoteka (skup podataka, upitnik ili kod) i njezin opis su dvije tablice, obje samo za dodavanje: datoteka se nikad ne mijenja ni ne briše, a opis je lanac verzija.

## Što radi

`createResearchAttachments(withActor)` daje četiri poziva, svaki u jednoj transakciji kroz RPC, nikad izravno u tablicu:

- `add(token, input)`: student rada bilježi datoteku čije je bajtove poslužitelj već pohranio, s prvim opisom; isti bajtovi u istom radu vraćaju postojeći redak (`created: false`) i opis se tada ne bilježi;
- `describe(token, attachmentId, expectedVersion, description)`: student bilježi sljedeću verziju opisa; verzija koja nije najnovija je `conflict`;
- `list(token, assignmentId, studentId)`: datoteke jednog rada s najnovijim opisom i paket predaje (`institution.research_attachment_package`); `studentId` prazan za vlastiti rad, inače rad studenta kojemu je pozivatelj čitatelj (nastavnik kolegija ili grupe, mentor);
- `read(token, attachmentId)`: jedna datoteka po id-u, za studenta rada ili čitatelja.

Paket predaje su datoteke čija najnovija verzija opisa kaže „uključeno”; dok je zahtjev za predaju živ (`evidence.request_live`), nijedna verzija se ne dodaje. Od zahtjeva za predaju (i prije nego što je predaja upisana) dok predaja nije povučena, ništa se ne dodaje i ne opisuje (`already_submitted`); zapis i zahtjev istog rada serijalizirani su na dokumentu rada (`app.research_attachment_hold`). Čitatelj paket vidi tek kad je predaja potvrđena potpisanom potvrdom (F-10); prije toga stanje je `none`.

Odbijanja su ishodi, ne iznimke: `ZD401` `unauthorized`, `ZD403` `not_found` (jedan odgovor za svako odbijanje, C-23), `ZD409` `conflict`, `ZD422` `invalid_input` (i rad na granici od 50 datoteka ili 200 MiB), `ZD423` `already_submitted`. Sve ostalo se baca. Oblik svakog retka provjerava se prije nego što izađe.

Dok se zadatak ocjenjuje anonimno, čitatelju kojem se imena ne kazuju popis i pojedina datoteka su `not_found`; student svoje i dalje čita ([work-ref](../work-ref/README.md), `namesWithheld`).
