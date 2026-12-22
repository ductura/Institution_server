# Crteži rada

Port crteža rada (PRILOG-CRTEZ-VERZIJE-SRV; migracija `20261225280000_work_drawing.sql`, ugovor [docs/contracts/work-drawings-v1.md](../../../docs/contracts/work-drawings-v1.md)): DWG, DXF, SVG, PDF ili PNG kao verzirani prilog rada, svaka verzija sa slikom za prikaz.

## Što radi

`createWorkDrawings(withActor)` daje četiri poziva, svaki u jednoj transakciji kroz RPC, nikad izravno u tablicu:

- `add(token, assignmentId, title, upload)`: student rada bilježi novi crtež s prvom verzijom čije je bajtove poslužitelj već pohranio; isti crtež (ista datoteka i slika) u istom radu vraća postojeći (`created: false`);
- `addVersion(token, drawingId, expectedVersion, upload)`: sljedeća verzija; `expectedVersion` mora biti najnovija (inače `conflict`), ponovljena upravo zabilježena verzija vraća se s `created: false`;
- `list(token, assignmentId, studentId)`: crteži jednog rada sa svim verzijama (najnovija prva); `studentId` prazan za vlastiti rad, inače rad studenta kojemu je pozivatelj čitatelj;
- `read(token, versionId)`: jedna verzija po id-u, za put koji čita bajtove (prikaz, preuzimanje); pristup iz odnosa prema radu tog crteža (C-23).

Crtež i verzija se ne mijenjaju i ne brišu (okidač u bazi). Svaku verziju RPC u istoj transakciji upisuje i u evidenciju (`evidence.work_drawing_record`). Ishodi su vrijednosti, ne iznimke: ZD401 `unauthorized`, ZD403 `not_found`, ZD409 `conflict`, ZD422 `invalid_input` (i granice: 50 crteža i 512 MiB po radu, 100 verzija po crtežu), ZD423 `already_submitted`; sve ostalo se baca. Odgovor se potvrđuje unutar transakcije, pa pogrešan odgovor poništava upis. Testovi: `work-drawings.test.ts`; ovlasti i oblik u bazi pokrivaju `db/main/tests/030-institution-access-matrix.sql` (odjeljak 1g3) i `408-work-drawing.sql`.

Dok se zadatak ocjenjuje anonimno, čitatelju kojem se imena ne kazuju popis i pojedina datoteka su `not_found`; student svoje i dalje čita ([work-ref](../work-ref/README.md), `namesWithheld`).

## Koje podatke dira

Tablice `institution.work_drawing` i `institution.work_drawing_version` glavne baze i (kroz RPC) `evidence.work_drawing_record`, samo kroz `institution.add_work_drawing`, `add_work_drawing_version`, `work_drawings` i `read_work_drawing_version`. Student i ustanova dolaze samo iz sesije.

## Što ne smije uvoziti

Ništa osim tipa `WithActor` iz `server/database` i pravila iz `server/domain` (karta servera).
