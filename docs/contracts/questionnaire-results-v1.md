# Rezultati upitnika za studente v1

Zadatak: STE-UPI-1-SRV (nalog orkestratora, Ductus#2083). Status: **aditivno, unatrag kompatibilno** (API minor 1.472.0; četiri nove rute, bez promjene postojećih i bez novih kodova grešaka). Migracija: `db/main/migrations/20261228010000_questionnaire_results.sql`. Objave rezultata dosad nije bilo: upitnik je imao samo stanja `draft`, `open` i `closed`.

## Načela

- **Student čita tek objavljeno.** Rezultate zatvorenog upitnika objavljuje nastavnik kolegija. Objava je jednosmjerna: povlačenja nema, a ponovljeni zahtjev ne mijenja ništa i vraća prvi dan objave.
- **Samo zbirno.** U odgovoru nema lista, osobe ni slobodnog teksta. Pitanje vrste `text` ima samo broj odgovora.
- **Najmanji broj odgovora** isti je kao u izvozu: `QUESTIONNAIRE_EXPORT_MIN_RESPONSES` (5, pretpostavka OP-V18-4; vrijednost potvrđuje vlasnik). Ispod 5 listova upitnik se ne može objaviti (409), a pitanje s manje od 5 odgovora nema nijednu brojku, ni to koliko ih je.
- **Samo ako mu je upitnik bio namijenjen** (C-23, iz odnosa): student je sada u kolegiju, a upitnik je ispunio ili je bio u kolegiju dok je upitnik bio otvoren. Student koji je došao nakon zatvaranja, student drugog kolegija ili druge ustanove, neobjavljen, nepoznat i neispravan id isti su 404.
- Nikad ocjena, rang ni usporedba osoba. Ruta ne zove pomoćnika. Podaci u testovima su izmišljeni.

## Rute

| Operacija                                | Ruta                                               | Pristup            |
| ---------------------------------------- | -------------------------------------------------- | ------------------ |
| `teacher.questionnaire-results.post`     | `POST /api/v1/teacher/questionnaires/{id}/results` | `course_teacher`   |
| `teacher.questionnaire-results.get`      | `GET /api/v1/teacher/questionnaires/{id}/results`  | `course_teacher`   |
| `student.questionnaire-results.list.get` | `GET /api/v1/student/questionnaire-results`        | `student_enrolled` |
| `student.questionnaire-results.get`      | `GET /api/v1/student/questionnaires/{id}/results`  | `student_enrolled` |

```
POST /teacher/questionnaires/{id}/results            (bez tijela)
-> 200 { id, publishedOn }

GET /teacher/questionnaires/{id}/results
-> 200 { id, publishedOn }                           (dan ili null)

GET /student/questionnaire-results
-> 200 { questionnaires: [{ id, courseId, title, publishedOn }] }

GET /student/questionnaires/{id}/results
-> 200 { id, courseId, title, publishedOn, responseCount,
         questions: [{ id, order, kind, text, answerCount, options, steps, mean }] }
```

- `options` (`single`, `multiple`): `[{ code, label, count }]` svih opcija po redoslijedu autora; `steps` (`scale`): `[{ value, count }]` svih koraka; `mean` (`scale`, `number`): prosjek na dvije decimale. Što se na vrstu pitanja ne odnosi je `null`.
- `answerCount: null` znači da je odgovora manje od 5; tada su i ostale brojke `null`.
- Je li objavljeno nastavnik čita zasebnom rutom, a ne novim poljem u obrascu upitnika: web odbija polje koje ne poznaje ([scripts/ci/README.md](../../scripts/ci/README.md)).
- Greške: 401 `unauthorized`, 403 (zaštita istog podrijetla), 404 `not_found`, 409 `conflict` (upitnik nije zatvoren ili ima manje od 5 listova), 503 `unavailable`. Odgovor izvan ugovora je 503 i ne šalje se. Svaki odgovor je `cache-control: no-store`.

## Granice

- Prag vrijedi za broj odgovora na pitanje, ne za pojedinu opciju: uz 5 ili više odgovora vidi se i opcija koju je odabrao jedan.
- Listovi koje je nastavnik unio s papira ulaze u zbroj.
- Vrijeme otvaranja i zatvaranja bilježi se od ove migracije. Upitnik zatvoren prije nje može se objaviti, ali ga čitaju samo studenti koji su ga ispunili.

## Testovi

`db/main/tests/513-questionnaire-results.sql` i matrica `030-institution-access-matrix.sql` (drugi student, drugi kolegij, druga ustanova, prag, jednosmjerna objava), `server/http/questionnaire-results.integration.test.ts`, adapter `server/database/questionnaire/questionnaire.test.ts`, vektori u `server/contracts/vectors/`, `tests/db/logout-old-cookie.integration.test.ts`. Lažni dev server ima jedan objavljen i jedan zatvoren, neobjavljen upitnik (`packages/test-fakes/dev-server/questionnaire-routes.ts`).
