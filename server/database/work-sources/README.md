# Izvori rada

Port popisa izvora rada studenta (SRV-7B; migracije `20261120180000_work_source.sql` i `20261120190000_work_source_teacher.sql`). Popis je bilježnica izvora (D-59) s istim zapisom izvora kao `sources[]` u dokumentu (D-226, Ductus `docs/contracts/document-schema-v2.md` §2), a uz zapis nosi ono što ugovor v3 stavlja u tablicu: DOI, ISBN, „b. g.” i oznaku preporučen ili obvezan (`docs/contracts/document-schema-v3.md`, „Izbor ugovora”).

## Što radi

`createWorkSources(withActor)` daje ove pozive, svaki u jednoj transakciji kroz RPC, nikad izravno u tablicu:

- `list(token, assignmentId, studentId)`: popis jednog rada redom upisa; `studentId` prazan za vlastiti rad, inače rad studenta kojemu je pozivatelj nastavnik (nositelj ili suradnik kolegija, nastavnik grupe, mentor);
- `save(token, input)`: student rada dodaje ili mijenja svoj izvor (isti `id` zapisa);
- `saveForStudent(token, input)`: nastavnik rada dodaje ili mijenja preporučen ili obvezan izvor u radu studenta;
- `listRecords(token, assignmentId)` i `saveRecord(token, {assignmentId, record})` (ED-POB-26-SRV): vlastiti popis i spremanje sa zapisom iz dokumenta v5 (odjeljak 2.12), i nepotpunim. Zapis koji i v2 može držati sprema se kao dosad. Ostali se označe (`extended`), pa ih `list` i nastavnikov pregled ne vraćaju, a `save` ih ne prepisuje;
- `listEntries(token, assignmentId)` i `saveEntry(token, {assignmentId, record})` (ED-FAK-04-SRV): isto za svih petnaest vrsta (odjeljak 2.12.1), uz `hasStyleRule`. Vrste iz `SOURCE_TYPES_NOT_WRITTEN` `saveEntry` odbija;
- `importSource(token, input)`, `importRecord(token, {assignmentId, record})` i `importEntry(token, {assignmentId, record})`: jedan unos uvezene datoteke, u obliku v2, v5 ili v5 sa svih petnaest vrsta (uz `hasStyleRule`; vrstu iz `SOURCE_TYPES_NOT_WRITTEN` odbija), pod bravom popisa: popis se ponovno čita, a duplikat (i izvora dodane vrste) ili pun popis se ne sprema;
- `remove` i `removeForStudent`: brisanje, svaka strana samo svojih izvora.

Zapis se provjerava cijelim `validateSources` prije baze; DOI mora biti malim slovima, a ISBN samo znamenke s ispravnom kontrolnom znamenkom (`isWorkSourceDoi`, `isWorkSourceIsbn`). Ishodi su vrijednosti, ne iznimke: ZD401 `unauthorized`, ZD403 `not_found` (jedan odgovor za svako odbijanje, C-23), ZD422 `invalid_input`; sve ostalo se baca. Spremljeni redak potvrđuje se unutar transakcije, pa pogrešan odgovor poništava upis. Testovi: `work-sources.test.ts`; ovlasti i oblik u bazi pokrivaju `db/main/tests/149-work-source.sql` i `150-work-source-teacher.sql`.

## Provjera postojanja izvora (NF-IZVORI-PROVJERA)

`compareWithCatalogue(izvor, zapis)` je čista usporedba spremljenog izvora sa zapisom kataloga: `found`, `not_found` ili `mismatch` s popisom dijelova koji se ne podudaraju (`title`, `author`, `year`). Naslov se uspoređuje bez dijakritika, velikih slova i interpunkcije (naslov s podnaslovom i bez njega je isti), autori po prezimenu ili nazivu ustanove, godina samo kad izvor nije „b. g.” i katalog je navodi. Katalog bez autora ne tvrdi razliku u autorima. To je činjenica, ne presuda i ne postotak (C-6..C-9); isti odgovor vidi student i nastavnik. Ruta `POST .../sources/{sourceId}/check` (`server/http/work-sources/check.ts`) prema Crossrefu (DOI) ili Open Libraryju (ISBN) šalje samo DOI ili ISBN izvora, nikad naslov, rad ni podatke studenta; ništa se ne sprema. Provjeru koja sprema ishod s vremenom radi zasebna ruta ([source-checks-v1](../../../docs/contracts/source-checks-v1.md), R-8). Vrata su ista kao kod Brzog izvora (D-201, D-232): lokalni lažni OIDC, `demo-fakultet`, student, dok DPIA ne kaže drugačije. Izvor bez DOI-ja i ISBN-a daje `no_identifier` bez odlaznog poziva. Pretraga kataloga po naslovu i nastavnička ruta nisu u ovom koraku.

## Tko ga zove

Ruta izvora rada (sljedeći korak, traka ugovora) preko `server/database/index.ts`.

## Koje podatke dira

Tablicu `institution.work_source` glavne baze, samo kroz `institution.work_sources`, `save_work_source`, `delete_work_source`, `save_teacher_work_source`, `delete_teacher_work_source`, `work_source_records`, `save_work_source_record`, `work_source_entries` i `save_work_source_entry`. Student i ustanova dolaze samo iz sesije.

## Što izvozi

`createWorkSources`, `isWorkSourceDoi`, `isWorkSourceIsbn` i tipove `WorkSource`, `WorkSourceInput`, `WorkSourceRecordV5`, `WorkSourceRecordList`, `WorkSourceRecordSave`, `WorkSourceEntry`, `WorkSourceEntryList`, `WorkSourceEntrySave`, `WorkSourceList`, `WorkSourceSave`, `WorkSourceRemove`, `WorkSourceRequirement`, `WorkSourceImport`, `WorkSourceRecordImport`, `WorkSources`. Portu nastavnikovih izvora daje i `heldV5Of` i `heldEntryOf` (redak kao zapis v5 s poljima koja nedostaju; drugi za sve vrste).

## Što ne smije uvoziti

Ništa osim `domain` i tipa `WithActor` iz `server/database` (karta servera).
