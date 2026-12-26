# Rezultati upitnika za studente v1

Zadatak: STE-UPI-1-SRV (nalog orkestratora, Ductus#2083). Status: **aditivno, unatrag kompatibilno** (API minor 1.472.0; pet novih ruta, bez promjene postojećih i bez novih kodova grešaka). Migracija: `db/main/migrations/20261228010000_questionnaire_results.sql`. Objave rezultata dosad nije bilo: upitnik je imao samo stanja `draft`, `open` i `closed`.

## Načela

- **Student čita tek objavljeno.** Rezultate zatvorenog upitnika objavljuje nastavnik kolegija. Ponovljena objava ne mijenja ništa i vraća isti dan.
- **Objava se može povući** (`DELETE`), npr. kad je objavljen krivi upitnik. Studentu je tada sve kao da objave nije bilo: 404 i prazan popis. Nakon povlačenja može se objaviti ponovno, s novim danom. Što je student dotad pročitao, ne može se vratiti.
- **Samo zbirno.** U odgovoru nema lista, osobe ni slobodnog teksta. Pitanje vrste `text` ima samo broj odgovora.
- **Najmanji broj odgovora** isti je kao u izvozu: `QUESTIONNAIRE_EXPORT_MIN_RESPONSES` (5, pretpostavka OP-V18-4; vrijednost potvrđuje vlasnik). Ispod 5 listova upitnik se ne može objaviti (409).
- **Zaštita malih brojeva** računa se u bazi (`institution.questionnaire_counts_safe`), na jednom mjestu za sve vrste pitanja, po istom načelu kao zbirni prikaz kolegija (`partitionIsSafe`): prikazani broj i ono što se iz njega dobije oduzimanjem je 0 ili najmanje 5. Raspodjela se daje cijela ili nikako, a prosjek samo uz raspodjelu koja se smije dati (za `number` vrijede brojevi istih vrijednosti). Što se ne daje je `null`, bez razloga.
- **Jednoglasan rezultat se ne prikazuje** (svi su odgovorili isto; kod više izbora i opcija koju su odabrali svi). Odluka vlasnika od 26. 12. 2026.
- **Trag objave:** tko je i kada objavio ili povukao rezultate ostaje u `audit.questionnaire_results_event`, u istoj transakciji kao i promjena. Retci se ne mijenjaju ni brišu i ne čita ih nijedna ruta; odlaze s ustanovom u izvozu pri izlasku.
- **Samo ako mu je upitnik bio namijenjen** (C-23, iz odnosa): student je sada u kolegiju, a upitnik je ispunio ili je bio u kolegiju dok je upitnik bio otvoren. Student koji je došao nakon zatvaranja, student drugog kolegija ili druge ustanove, neobjavljen, nepoznat i neispravan id isti su 404.
- Nikad ocjena, rang ni usporedba osoba. Ruta ne zove pomoćnika. Podaci u testovima su izmišljeni.

## Rute

| Operacija                                | Ruta                                                 | Pristup            |
| ---------------------------------------- | ---------------------------------------------------- | ------------------ |
| `teacher.questionnaire-results.post`     | `POST /api/v1/teacher/questionnaires/{id}/results`   | `course_teacher`   |
| `teacher.questionnaire-results.delete`   | `DELETE /api/v1/teacher/questionnaires/{id}/results` | `course_teacher`   |
| `teacher.questionnaire-results.get`      | `GET /api/v1/teacher/questionnaires/{id}/results`    | `course_teacher`   |
| `student.questionnaire-results.list.get` | `GET /api/v1/student/questionnaire-results`          | `student_enrolled` |
| `student.questionnaire-results.get`      | `GET /api/v1/student/questionnaires/{id}/results`    | `student_enrolled` |

```
POST /teacher/questionnaires/{id}/results            (bez tijela)
-> 200 { id, publishedOn }

DELETE /teacher/questionnaires/{id}/results          (bez tijela)
-> 200 { id, publishedOn: null }                     (i kad objave nije bilo)

GET /teacher/questionnaires/{id}/results
-> 200 { id, publishedOn }                           (dan ili null)

GET /student/questionnaire-results
-> 200 { questionnaires: [{ id, courseId, title, publishedOn }] }

GET /student/questionnaires/{id}/results
-> 200 { id, courseId, title, publishedOn, responseCount,
         questions: [{ id, order, kind, text, answerCount, options, steps, mean }] }
```

- `options` (`single`, `multiple`): `[{ code, label, count }]` svih opcija po redoslijedu autora; `steps` (`scale`): `[{ value, count }]` svih koraka; `mean` (`scale`, `number`): prosjek na dvije decimale. Što se na vrstu pitanja ne odnosi je `null`.
- `count` je 0 ili najmanje 5. `answerCount: null`, a tada i ostale brojke, i `null` u `options`, `steps` ili `mean` znače samo da se podatak ne prikazuje.
- Je li objavljeno nastavnik čita zasebnom rutom, a ne novim poljem u obrascu upitnika: web odbija polje koje ne poznaje ([scripts/ci/README.md](../../scripts/ci/README.md)).
- Greške: 401 `unauthorized`, 403 (zaštita istog podrijetla), 404 `not_found`, 409 `conflict` (upitnik nije zatvoren ili ima manje od 5 listova), 503 `unavailable`. Odgovor izvan ugovora je 503 i ne šalje se. Svaki odgovor je `cache-control: no-store`.

## Granice

- U malom kolegiju često se vidi samo broj odgovora. Prosjek pitanja vrste `number` rijetko se prikazuje jer su vrijednosti obično različite.
- Listovi koje je nastavnik unio s papira ulaze u zbroj.
- Vrijeme otvaranja i zatvaranja bilježi se od ove migracije. Upitnik zatvoren prije nje može se objaviti, ali ga čitaju samo studenti koji su ga ispunili.

## Testovi

`db/main/tests/513-questionnaire-results.sql` i matrica `030-institution-access-matrix.sql` (drugi student, drugi kolegij, druga ustanova, prag, mali brojevi, povlačenje, trag), `tests/db/questionnaire-results-race.integration.test.ts` (dva nastavnika istodobno), `server/http/questionnaire-results.integration.test.ts`, adapter `server/database/questionnaire/questionnaire.test.ts`, vektori u `server/contracts/vectors/`, `tests/db/logout-old-cookie.integration.test.ts`. Lažni dev server ima jedan objavljen i jedan zatvoren, neobjavljen upitnik (`packages/test-fakes/dev-server/questionnaire-routes.ts`).
