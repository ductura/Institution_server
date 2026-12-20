# Port anonimnog ocjenjivanja (ANON-OCJENJIVANJE-SRV)

`createAnonymousGrading(withActor)` čita i mijenja anonimno ocjenjivanje jednog zadatka kroz funkcije migracije `20261226010000`:

- `read(token, assignmentId)` → `collaboration.anonymous_grading_state`: stanje (`off`, `hidden`, `revealed`), vrijeme i ime nastavnika zadnje promjene, broj predanih radova bez objavljene ocjene.
- `put(token, assignmentId, enabled)` → `collaboration.set_anonymous_grading`: nositelj kolegija uključuje ili isključuje, samo dok nijedan rad nije predan. Timski zadatak se nikad ne ocjenjuje anonimno, jer popis timova (`teacher.work-teams.get`) imenuje svakog člana: uključivanje dok su timovi uključeni je ZD409, a okidač `assignment_team_setting_not_anonymous` odbija uključivanje timova dok je zadatak skriven (ZD409, 409 u `institution.assignment-team-setting.put`).
- `reveal(token, assignmentId)` → `collaboration.reveal_anonymous_grading`: nositelj kolegija otkriva imena tek kad svaki predani rad ima objavljenu ocjenu; otkrivanje je konačno i zapisano (tko, kada).

Odbijanja su ishodi: ZD401 `unauthenticated`, ZD403 `not_found` (tuđe = nepostojeće, C-23), ZD422 `invalid`, ZD409 `conflict`. Redak izvan očekivanog oblika je `unavailable`.

Dok je zadatak skriven, `collaboration.anonymous_grading_hides` vraća `true` nastavniku zadatka, pa čitači nastavnika vraćaju imena kao `null` (kao za račun bez imena): pregled zadatka i brzi put (`server/institution/course-students.ts`, `server/teacher/fast-path.ts`), radovi za skupno preuzimanje i Merlin (`server/database/submitted-works/`), izvoz stanja zadatka i kolegija (`server/database/teacher-submissions/status-export.ts`, redoslijed po ID-u studenta umjesto po imenu), zaglavlje rada koji nastavnik otvara (`teacher.work.get`, `server/database/teacher-work/`). Ime zadržava samo maskiranje osobnih imena asistenta (`createTeacherWork(withActor, { anonymousGrading: "keep" })`), jer ga treba da ga sakrije od pružatelja; nikad ga ne prikazuje. Popis studenata kolegija (`teacher.course-students.get`) izostavlja skriveni zadatak.

Testovi: `anonymous-grading.test.ts` (port), `server/institution/anonymous-grading.pg.integration.test.ts` (stvarne migracije, maskiranje i otkrivanje), pgTAP `db/main/tests/420-anonymous-grading.sql`.
