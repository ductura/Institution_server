# Ispitni rokovi fakulteta v1

**Status: ugovor zadatka SRV-ED-ROK-FAKULTETA** (`srv-ed-rok-fakulteta`, `Risk: critical`). Izvor je nalog na Ductus#2063 (c.7393848661): izdvojeno iz SRV-ED-ROKOVI 3. 12. 2026. Odluka vlasnika 3. 12.: rok fakulteta su ispitni rokovi koje fakultet objavljuje na svojim mrežnim stranicama. Ugovor je aditivan: tri nove rute i jedno novo neobavezno polje; nijedna postojeća ruta ni funkcija se ne mijenja. API 1.232.0.

Kod:

- migracija `db/main/migrations/20261221570000_rok_fakulteta.sql`;
- pgTAP `db/main/tests/315-faculty-exam-term.sql`, redci u `002-matrix-coverage.sql` i `030-institution-access-matrix.sql`;
- ruta `server/contracts/routes/faculty-exam-terms.ts`, polje `facultyExamTerm` u `server/contracts/routes/student-work.ts`, vektori `server/contracts/vectors/institution.faculty-exam-terms.*.json`;
- priključak baze `server/database/faculty-exam-terms/`, čitač studentskih radova `server/database/student-work/works.ts`, HTTP rub `server/http/faculty-exam-terms/`, montiran u `server/server.ts`;
- lažni dev server `packages/test-fakes/dev-server/faculty-exam-term-routes.ts`.

## Rute

| Ruta                                                     | Operacija                               | Tijelo                          | Odgovor |
| -------------------------------------------------------- | --------------------------------------- | ------------------------------- | ------- |
| `GET /api/v1/institution/faculty-exam-terms`             | `institution.faculty-exam-terms.get`    | —                               | 200     |
| `POST /api/v1/institution/faculty-exam-terms`            | `institution.faculty-exam-terms.post`   | `{ name, startsOn, sourceUrl }` | 201     |
| `DELETE /api/v1/institution/faculty-exam-terms/{termId}` | `institution.faculty-exam-terms.delete` | —                               | 204     |
| `GET /api/v1/student/works`                              | `student-work.works.get`                | —                               | 200     |

- Rokove unosi, čita i povlači samo potvrđeni administrator ustanove (uloga `admin`, potvrđena i nepovučena); svi ostali dobivaju 403. Ustanova, autor i vrijeme dolaze iz sesije i sata baze.
- `name`: 1 do 120 znakova, NFC, bez kontrolnih i bidi znakova i bez razmaka na rubovima (isto pravilo kao naziv točke verzije). `startsOn`: dan koji postoji, od 2000-01-01 do 2099-12-31. `sourceUrl`: `https` poveznica na stranicu fakulteta, samo ispisivi ASCII (međunarodna domena u punycodeu), bez korisnika i lozinke, najviše 2048 znakova. Sve drugo je 422.
- Isti dan, naziv i izvor kao rok koji stoji vraća taj rok (ponovni pokušaj ništa ne piše). Isti dan i naziv s drugim izvorom, ili 501. rok koji stoji, je 409.
- Rok se nikad ne mijenja i ne briše. Pogrešan se povlači: redak čuva tko ga je unio i kada te tko ga je povukao i kada. Nepoznat, tuđ, već povučen i neispravan id su isti 404.
- Poslužitelj poveznicu nikad ne otvara. Automatsko dohvaćanje sa stranica fakulteta nije dio ovog ugovora.
- `student-work.works.get`: svaki rad nosi `facultyExamTerm`, najbliži rok vlastite ustanove koji nije prošao (dan u Zagrebu; rok današnjeg dana još vrijedi), s nazivom, danom i izvorom, ili `null`. Rok vidi samo student ustanove (otvoreno studentsko članstvo u kolegiju ustanove ili student otvorenog mentorstva sa zadatkom), isti odnos kao za pravila fakulteta (C-23). Stariji poslužitelj polje ne šalje.

## Pohrana

`institution.faculty_exam_term` ima RLS (FORCE) i samo politiku vlasnika; `ductus_app` nema nijedno pravo na tablici. Čita je i piše isključivo kroz četiri `SECURITY DEFINER` funkcije: `faculty_exam_terms`, `add_faculty_exam_term`, `withdraw_faculty_exam_term` i `student_nearest_faculty_exam_term`. Okidač dopušta samo jednokratno povlačenje; promjena ostalih stupaca, brisanje i `TRUNCATE` su ZD403.
