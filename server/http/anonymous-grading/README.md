# Anonimno ocjenjivanje zadatka (ANON-OCJENJIVANJE-SRV)

- `GET /api/v1/teacher/assignments/{assignmentId}/anonymous-grading`: stanje za nastavnika zadatka (nositelj kolegija ili nastavnik seminarske grupe kolegija).
- `GET /api/v1/teacher/assignments/{assignmentId}/anonymous-grading-v2`: isto stanje i `worksStarted`, je li rad na zadatku započet; sučelje tada prije uključivanja upozorava.
- `PUT /api/v1/teacher/assignments/{assignmentId}/anonymous-grading` s tijelom `{enabled}`: nositelj kolegija uključuje ili isključuje, samo prije prve predaje; poslije je 409.
- `POST /api/v1/teacher/assignments/{assignmentId}/anonymous-grading/reveal` bez tijela: nositelj kolegija otkriva imena kad svaki predani rad ima objavljenu ocjenu; inače 409. Ponovljeno otkrivanje vraća `changed: false`.

Neispravan, tuđ ili nepoznat ID je 404 (C-23), upit na čitanju 422, odgovor izvan ugovora ili iznimka 503 (prijavljena, bez pojedinosti). Bez AI postotka, detektora i rangiranja: mijenja se samo tko vidi ime. Test: `anonymous-grading.integration.test.ts`.
