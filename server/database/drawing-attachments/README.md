# Crteži uz rad

Port crteža uz rad (PRILOG-CRTEZ-VERZIJE-SRV; migracija `20261224600000_drawing_attachment.sql`, pgTAP `db/main/tests/399-drawing-attachment.sql` i retci u `030-institution-access-matrix.sql`). Crtež (DWG, DXF, SVG, PDF ili PNG) i njegove verzije su dvije tablice, obje samo za dodavanje: verzija se nikad ne mijenja ni ne briše.

## Što radi

`createDrawingAttachments(withActor)` daje četiri poziva, svaki u jednoj transakciji kroz RPC, nikad izravno u tablicu:

- `add(token, assignmentId, title, input)`: student rada bilježi novi crtež s prvom verzijom čije je bajtove poslužitelj već pohranio; isti naslov i isti bajtovi crteža i slike za prikaz vraćaju postojeći crtež (`created: false`);
- `addVersion(token, drawingId, expectedVersion, input)`: student bilježi sljedeću verziju svog crteža; verzija koja nije najnovija je `conflict`, a ponovljena najnovija vraća nju (`created: false`);
- `list(token, assignmentId, studentId)`: svi crteži jednog rada sa svim verzijama, od najstarije; `studentId` prazan za vlastiti rad, inače rad studenta kojemu je pozivatelj čitatelj (nastavnik kolegija ili grupe, mentor);
- `read(token, drawingId, version)`: jedna verzija s radom kojemu pripada, za studenta rada ili čitatelja.

Svaka verzija bilježi tko ju je zabilježio, kada i kratak sažetak promjene, a smije imati i sliku za prikaz (SVG, PDF ili PNG). Od zahtjeva za predaju dok predaja nije povučena ništa se ne dodaje (`already_submitted`).

Odbijanja su ishodi, ne iznimke: `ZD401` `unauthorized`, `ZD403` `not_found` (jedan odgovor za svako odbijanje, C-23), `ZD409` `conflict`, `ZD422` `invalid_input` (i rad na granici od 50 crteža ili 500 MiB te crtež sa 100 verzija), `ZD423` `already_submitted`. Sve ostalo se baca. Oblik svakog retka provjerava se prije nego što izađe.
