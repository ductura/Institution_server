# Etape zadatka kolegija v1

Zadatak: FUN-PLANER-SRV `meduroci-zadatka-ruta` (Ductus#2063, nalog c.7261319349). Status: **aditivno, unatrag kompatibilno** (API 1.196.0). Baza je `20261221140000_assignment_milestones.sql` iz FUN-PLANER-BAZA (RPC `app.read_assignment_milestones`, `app.replace_assignment_milestones`; nova tablica se ne uvodi, etape su u `institution.work_milestone`). Rute su montirane iz `server/http/assignment-milestones/` (`createAssignmentMilestonesRoutesFor(databases.main)`). Lažni dev server ih odgovara izmišljenim podacima i dijeli stanje s rutama etapa rada.

## Načela

- **Etape postavlja nastavnik kolegija** zadatka kolegija (C-23, iz odnosa, ne iz uloge). Student, nastavnik drugog kolegija ili druge ustanove, mentor mentorskog zadatka (njegove etape ostaju u `work.milestone-plan.*`), nepoznati i neispravan id zadatka dobivaju isti 404.
- **Piše se cijeli popis.** Redoslijed u polju je redoslijed etapa. Etapa s `id` ostaje (s novim naslovom, opisom i rokom), etapa bez `id` je nova, etapa izostavljena iz popisa uklanja se zajedno sa svojim rokovima po radu. Etapa koju je neki rad predao ili za koju ima stanje ne uklanja se (409, ništa se ne mijenja).
- **Studenti vide etape odmah** kroz `work.milestones.get` i `work.milestone-states.get` svog rada u tom zadatku; nastavnik rada i dalje pomiče rok jedne etape za jedan rad (`work.milestones.patch`).
- **Zasad samo rokovi.** Etapu zadatka bez mentorstva nitko ne odobrava, pa `work.milestones.submit.post` za nju daje postojeći 409 `conflict`. Ugovor te rute se ne mijenja: `contracts:breaking` i izmjenu `summary` smatra prijelomnom (kao odluka za dizajn 1.2), pa je 409 opisan u `summary` od `teacher.assignment-milestones.put` i ovdje. Ništa ne ide u evidenciju, sažetak procesa ni predaju.
- Samo izmišljeni podaci u vektorima, fixtureima i primjerima.

## Rute

Obje na `/api/v1/teacher/assignments/{assignmentId}/milestones`, pristup `course_teacher`. Svaka ima 401 `unauthorized`, 404 `not_found` i 503 `unavailable`; `PUT` još `MUTATION_GUARD`, 415, 400 `invalid_json`, 422 `invalid_input` i 409 `conflict`. Nova klasa pristupa se ne uvodi, nema novih kodova grešaka.

| ID rute                             | Metoda | Opis                                          |
| ----------------------------------- | ------ | --------------------------------------------- |
| `teacher.assignment-milestones.get` | `GET`  | etape zadatka po redu (prazan popis ako nema) |
| `teacher.assignment-milestones.put` | `PUT`  | zamjenjuje cijeli popis, odgovara novim       |

Odgovor: `{milestones: [{id, title, description, dueAt}]}`, najviše 20. `description` je `""` kad nije zadan, `dueAt` je UTC trenutak (`Date.toISOString`).

Tijelo `PUT` (zatvoreno, do 64 KiB): `{milestones: [{id?, title, description?, dueAt}]}`, najviše 20.

- `id`: UUID etape ovog zadatka; nepoznat, tuđi ili ponovljen id je 422.
- `title`: 1 do 200 znakova, ne prazan; `description`: do 2000 znakova.
- `dueAt`: trenutak s pomakom (`Z` ili `±hh:mm`), ne raniji od prethodne etape i unutar razdoblja zadatka (od otvaranja do roka trenutačne verzije); inače 422.

## Proširenje bez prijelomne promjene

Predaja etape uz odobrenje nastavnika dolazi kasnije (FUN-ETAPE-PREDAJA-SRV). Stanje etape tada ulazi kao **novo neobavezno polje** objekta etape u odgovoru (npr. `approval`), a u tijelu `PUT` kao novo neobavezno polje zatvorenog objekta. `server/contracts/breaking.ts` oba slučaja smatra sigurnima, pa ta promjena ostaje minor. Postojeća polja i značenje praznog popisa se ne mijenjaju.

## Što ugovor ne odlučuje

- predaju i odobravanje etape zadatka kolegija (FUN-ETAPE-PREDAJA-SRV);
- predložak etapa ustanove za zadatke kolegija (postoji samo za mentorstva, `institution.milestone-template.*`);
- obavijesti studentima o promjeni etapa.
