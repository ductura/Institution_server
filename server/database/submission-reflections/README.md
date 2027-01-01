# submission-reflections

Port za osvrt uz predaju (EF-14): što je student preradio i zašto, s nitima komentara na koje odgovara (migracija `20270101002000`).

- `add` upisuje student zadatka (`app.add_submission_reflection`), za predaju tima jedan od trenutačnih članova. Jedna predaja ima jedan osvrt; drugi je `conflict`. Nit koja nije iz tog rada, ili je student ne vidi, je `invalid_input`.
- `read` čita student zadatka (`app.my_submission_reflections`), i uz svoje povučene predaje.
- `readAsTeacher` čita onaj tko smije čitati rad (`app.teacher_submission_reflections`), bez povučenih predaja. Radi i dok su imena skrivena.
- Oznake niti ostaju kako su upisane, i kad se nit poslije ukloni.
- Svi ostali, tuđa i povučena predaja dobivaju `not_found`, kao i zadatak koji ne postoji (C-23).

Pristup i upis provjerava `db/main/tests/568-submission-reflection.sql`, a rute s portom `server/http/submission-reflections/submission-reflections.pg.integration.test.ts`.
