# Ugovor: crteži rada (drawing-attachments-v1)

PRILOG-CRTEZ-VERZIJE-SRV (Ductus#2074). Crteži uz rad: DWG, DXF, SVG, PDF ili PNG s verzijama. Svaka verzija bilježi tko ju je zapisao, kada i kratak sažetak promjene, a može nositi i izvezenu sliku za prikaz (SVG, PDF ili PNG). API 1.375.0, aditivno uz `openapi/v1.json`. Migracija `20261224600000_drawing_attachment.sql`.

## Rute

| Operacija                       | Ruta                                                                           | Tko                       |
| ------------------------------- | ------------------------------------------------------------------------------ | ------------------------- |
| `student.drawings.post`         | `POST /api/v1/student/assignments/{assignmentId}/drawings`                     | student rada              |
| `student.drawings.get`          | `GET /api/v1/student/assignments/{assignmentId}/drawings`                      | student rada              |
| `student.drawing-versions.post` | `POST /api/v1/student/drawings/{drawingId}/versions`                           | student rada              |
| `teacher.drawings.get`          | `GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/drawings` | čitatelj rada             |
| `work.drawing-file.get`         | `GET /api/v1/drawings/{drawingId}/versions/{version}/file`                     | student rada ili čitatelj |
| `work.drawing-display.get`      | `GET /api/v1/drawings/{drawingId}/versions/{version}/display`                  | student rada ili čitatelj |

Čitatelj rada je nastavnik ili suradnik kolegija, nastavnik seminarske grupe ili mentor. Pristup nastaje samo iz odnosa (C-23): tuđi, nepoznat ili neispravan id, zadatak, student ili verzija su isti 404. Bez sesije 401. `{version}` je cijeli broj od 1 do 100.

## Prijenos

Tijelo `POST .../drawings`: `title` (1 do 200 znakova), `fileName`, `contentBase64` (standardni Base64, do 10 MiB), `displayContentBase64` (standardni Base64 do 5 MiB ili `null`) i `summary` (1 do 500 znakova). Tijelo `POST .../versions` ima umjesto `title` polje `expectedVersion`: verziju koja se mijenja. Ako to nije najnovija verzija, odgovor je 409 `conflict`.

- Vrstu datoteke poslužitelj izvodi iz bajtova, nikad iz nastavka ni iz vrste medija klijenta. Naziv datoteke mora završavati nastavkom te vrste (`.dwg`, `.dxf`, `.svg`, `.pdf`, `.png`), inače 422.
- Slika za prikaz smije biti samo SVG, PDF ili PNG.
- PNG mora imati ispravnu strukturu i dimenzije unutar granica slika rada.
- SVG koji može pokrenuti skriptu ili učitati išta izvan sebe (skripta, `foreignObject`, rukovatelji `on*`, vanjska poveznica, `@import`, DOCTYPE i slično) odbija se s 422.
- DWG se sprema točno kako je učitan; poslužitelj ga ne mijenja i ne pretvara.
- Tekst se obrezuje; kontrolni znakovi se odbijaju (422).
- Ponovljeni isti naslov i isti bajtovi vraćaju postojeći crtež (`created: false`); ponovljeni bajtovi najnovije verzije vraćaju nju (`created: false`).
- Granice: najviše 50 crteža po radu, 100 verzija po crtežu i 500 MiB ukupno po radu (422 iznad toga). Dok rad ima živu predaju: 409 `already_submitted`.

Svaki spremljeni prijenos zapisuje jedan zapis `attachment.drawing_uploaded` u dnevnik (vrsta datoteke, ima li slike za prikaz, je li novi crtež i je li što spremljeno; nikad naziv ni bajtove).

## Odgovori

Pisanje vraća `{ drawing: { drawingId, title, createdAt }, version, created }`. Popis vraća `{ drawings: [{ drawingId, title, createdAt, versions }] }`, verzije od najstarije. Verzija: `version`, `fileName`, `format`, `mediaType`, `byteSize`, `sha256`, `display` (`{ format, mediaType, byteSize, sha256 }` ili `null`), `summary`, `recordedBy` (id studenta), `recordedAt`. Oznaka pohrane se nikad ne vraća.

`work.drawing-file.get` i `work.drawing-display.get` vraćaju `{ drawing, version, contentBase64 }` nakon provjere duljine i SHA-256 spremljenih bajtova. Verzija bez slike za prikaz daje 404 na ruti prikaza.

## Pogreške

| Status | Kod                                                 |
| ------ | --------------------------------------------------- |
| 400    | `invalid_json` i pogreške okvira tijela             |
| 401    | `unauthorized`                                      |
| 403    | `origin_missing`, `origin_mismatch`, `cross_site`   |
| 404    | `not_found`                                         |
| 408    | `body_timeout`                                      |
| 409    | `already_submitted`; `conflict` (samo nova verzija) |
| 413    | `body_too_large`                                    |
| 415    | `unsupported_media_type`                            |
| 422    | `invalid_input`                                     |
| 503    | `unavailable`                                       |
