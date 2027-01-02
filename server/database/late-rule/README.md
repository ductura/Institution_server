# late-rule

Port za pravilo zadatka o kasnoj predaji (5-M21-SRV): je li dopuštena, što iz nje slijedi riječima nastavnika i otkad to vrijedi.

- `set` piše nastavnik zadatka (`institution.set_assignment_late_rule`). Isto pravilo ponovno ne mijenja ništa i zadržava vrijeme.
- `read` čita student zadatka (`app.my_assignment_late_rule`), `readAsTeacher` nastavnik zadatka (`app.teacher_assignment_late_rule`). Svi ostali dobivaju `not_found`, kao i za zadatak koji ne postoji (C-23).
- Tekst posljedice samo se prikazuje. Iz njega se ništa ne računa; umanjenje koje nastavnik sam uključi zasebna je postavka (OC-45, `../points-rule`).
- Svaku promjenu bilježi okidač u `institution.assignment_late_rule_change`, pa i onu kroz stariji `institution.set_late_submission_allowed`.
- `late` i `lateAsTeacher` čitaju kasne predaje s pravilom koje je vrijedilo na njihov rok (`app.my_late_submissions`, `app.teacher_late_submissions`). Pravilo postavljeno nakon roka nikad se ne prikazuje kao tadašnje.

Pristup i povijest provjeravaju `db/main/tests/556-assignment-late-rule.sql` i `557-late-submissions.sql`, a rute s portom `server/http/late-rule/late-rule.pg.integration.test.ts`.
