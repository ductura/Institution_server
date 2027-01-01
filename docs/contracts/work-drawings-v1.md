# Ugovor: crteži rada s verzijama (work-drawings-v1)

PRILOG-CRTEZ-VERZIJE-SRV (Ductus#2074, nalog c.7861970585; Daniel 18. 12. 2026., popis „što gradimo do ponedjeljka”). Tehnički crteži kao verzirani prilozi rada: DWG, DXF, SVG, PDF i PNG, svaka verzija sa slikom za prikaz, tko ju je dodao, kada i sažetkom. API 1.383.0, aditivno uz `openapi/v1.json`. Migracija `20261225280000_work_drawing.sql`.

## Rute

| Operacija                            | Ruta                                                                           | Tko                       |
| ------------------------------------ | ------------------------------------------------------------------------------ | ------------------------- |
| `student.work-drawings.post`         | `POST /api/v1/student/assignments/{assignmentId}/drawings`                     | student rada              |
| `student.work-drawing-versions.post` | `POST /api/v1/student/drawings/{drawingId}/versions`                           | student rada              |
| `student.work-drawings.get`          | `GET /api/v1/student/assignments/{assignmentId}/drawings`                      | student rada              |
| `teacher.work-drawings.get`          | `GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/drawings` | čitatelj rada             |
| `work.work-drawing-preview.get`      | `GET /api/v1/work-drawing-versions/{versionId}/preview`                        | student rada ili čitatelj |
| `work.work-drawing-file.get`         | `GET /api/v1/work-drawing-versions/{versionId}/file`                           | student rada ili čitatelj |
| `work.replay-drawing-versions.get`   | `GET /api/v1/works/{documentId}/replay-drawing-versions`                       | student rada ili čitatelj |

Čitatelj rada je nastavnik ili suradnik kolegija, nastavnik seminarske grupe ili mentor (`institution.work_source_access`). Pristup nastaje samo iz odnosa (C-23): tuđi, nepoznat ili neispravan id, zadatak, crtež, verzija ili student su isti 404. Bez sesije 401.

## Prijenos

Novi crtež (`POST .../drawings`): `title` (1 do 200 znakova), `summary` (do 500 ili `null`), `fileName`, `contentBase64` (standardni Base64, do 16 MiB) i `previewBase64` (do 8 MiB ili `null`). Sljedeća verzija (`POST .../versions`): `expectedVersion` (najnovija verzija koja se mijenja), `summary` (obavezan, 1 do 500) i ista polja datoteke. Tekst se obrezuje; prazan sažetak prve verzije postaje `null`; kontrolni znakovi se odbijaju (422).

Vrstu poslužitelj izvodi iz nastavka imena i provjerava je po sadržaju, nikad od klijenta:

- `.dwg` (`image/vnd.dwg`): počinje oznakom verzije `AC1012` do `AC1039`;
- `.dxf` (`image/vnd.dxf`): binarni DXF (oznaka `AutoCAD Binary DXF`) ili tekstni, kojem je prva skupina (nakon komentara 999) `0/SECTION`, a zadnja `0/EOF`;
- `.pdf` (`application/pdf`): počinje s `%PDF-`;
- `.png` (`image/png`): cijeli PNG; sprema se bez metapodataka (eXIf, tEXt, zTXt, iTXt, tIME), kao slike rada (DAN-1121);
- `.svg` (`image/svg+xml`): do 512 KiB; sprema se i poslužuje samo sanitizirana datoteka (`sanitizeSvg`, kao SLIKA-SVG-SRV).

DWG i DXF aplikacija nikad ne crta ni ne uređuje: pohranjuju se i uvijek dolaze sa slikom za prikaz (`previewBase64`: PDF, PNG ili SVG; vrsta po sadržaju). Bez slike je 422. PDF, PNG i SVG su sami svoja slika: `previewBase64` mora biti `null` (inače 422), a u odgovoru `preview.sameAsFile` je `true`.

Datoteka koja nije vrsta svog nastavka, nepoznat nastavak ili ime s putanjom su 422. Granice: 50 crteža i 512 MiB pohrane po radu (datoteke i zasebne slike), 100 verzija po crtežu (422 iznad).

Isti crtež (ista datoteka i slika, isti SHA-256) ponovno u istom radu vraća postojeći crtež (`created: false`) bez promjene naslova. Ponovljeno slanje upravo zabilježene verzije (najnovija je ona iza `expectedVersion`, s istom datotekom, slikom i sažetkom) vraća je s `created: false`. Svaka druga verzija koja nije iza najnovije je 409 `conflict`, pa dvije kartice ne prepisuju jedna drugu.

## Povijest verzija

Crtež: `drawingId`, `title`, `createdAt` i `versions`, najnovija prva. Verzija: `versionId`, `version`, `summary`, `authorId` (račun koji ju je dodao; zasad uvijek student rada), `createdAt`, `file` (`fileName`, `mediaType`, `byteSize`, `sha256`) i `preview` (`mediaType`, `byteSize`, `sha256`, `sameAsFile`). Popis crteža je redom upisa. Verzija se nikad ne mijenja ni ne briše; promjena crteža je sljedeća verzija.

`work.work-drawing-preview.get` daje sliku za prikaz (`previewBase64`), a `work.work-drawing-file.get` datoteku za preuzimanje (`contentBase64`), oboje nakon provjere duljine i SHA-256 spremljenih bajtova; SVG se poslužuje samo ako ga sanitizator ne bi promijenio (inače 503).

## Mjesto u snimci

`work.replay-drawing-versions.get` (R-11) daje sve verzije crteža rada redom kojim ih je poslužitelj zabilježio, za reprodukciju nastanka rada. Svaka ima `afterSegmentHash`: hash zadnjeg segmenta zapisa koji je poslužitelj primio prije nje, ili `null` ako je verzija zabilježena prije prvog segmenta. Mjesto određuje poslužitelj redoslijedom primitka; vrijeme se ne šalje. Uz mjesto idu `drawingId`, `versionId`, `title`, `version`, `summary` i opis slike za prikaz, a sama slika otvara se postojećom rutom `work.work-drawing-preview.get`.

Čita tko smije i snimku i crteže rada: student rada i čitatelj dobivaju isti popis, a svi ostali 404. Rad bez crteža daje prazan popis. Dok zadatak skriva imena, `{documentId}` je oznaka rada, kao i u snimci.

- Segment napisan bez mreže stiže kasnije, pa verzija može stajati ranije nego što je nastala.
- U zajedničkom radu popis sadrži samo crteže studenta pod kojim se rad vodi.

## Evidencija

Svaka verzija upisuje se i u evidenciju (`evidence.work_drawing_record`, samo dodavanje): tko (iz sesije), ustanova, zadatak, crtež, broj verzije i SHA-256 datoteke i slike, u istoj transakciji kao verzija. Upis ide samo kroz RPC; nijedna uloga aplikacije ne čita ni ne piše tablicu izravno.

## Predaja

Od klika na predaju dok je zahtjev živ (nije povučen, vraćen na doradu ni zamijenjen), ništa se ne dodaje: 409 `already_submitted`. Pravilo i zaključavanje dokumenta rada su ista kao za priloge istraživanja (`institution.research_attachment_locked`, research-attachments-v1 „Paket predaje”).

## Granice

- Crteži zasad ne ulaze u potpisani izvoz predaje ni u paket predaje priloga istraživanja; to je promjena formata kritičnog izvoza i ide zasebnim zadatkom.
- Čitanje crteža ne upisuje se u dnevnik pristupa, kao ni čitanje privitaka rada i priloga istraživanja.
- Zapis radnje u dnevnik radnji (`public.action_record`) nije dodan: zatvoreni popis radnji mijenja i ugovor action-log-v1, pa ide zasebnim zadatkom ako bude potreban.
- Verziju zasad dodaje samo student rada; suradnici timskog rada nisu uključeni.

## Pravila proizvoda

Crteži se ne ocjenjuju, ne rangiraju i ne uspoređuju; ništa ovdje ne daje oznaku o studentu. Samo izmišljeni podaci u testovima i primjerima.
