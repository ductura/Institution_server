# points-rule

Port za dvije postavke zadatka o bodovima (OC-9 i OC-45, Daniel 2. 1. 2027.). Obje su isključene dok ih nastavnik ne uključi.

- `set` piše nastavnik zadatka (`institution.set_assignment_points_rule`), `readAsTeacher` ih čita (`app.teacher_assignment_points_rule`). Iste postavke ponovno ne mijenjaju ništa i zadržavaju vrijeme. Vježba ne prima nijednu.
- `read` čita student zadatka (`app.my_assignment_points_rule`): samo pravilo kašnjenja i otkad vrijedi, ne i zbrajaju li se bodovi.
- `work` čita nastavnik rada: zbroj bodova vlastitih oznaka (`app.teacher_work_points`) i račun umanjenja za svaku kasnu predaju (`app.teacher_work_late_deductions`). Vrijedi pravilo koje je stajalo na rok te predaje, pa kasnija promjena ne djeluje unatrag.
- Račun je u `server/domain/points-rule`: bodovi se zbrajaju u desetinkama, težine se ne koriste, a umanjenje se računa samo od potpunog zbroja.
- Ništa se od toga ne sprema i ništa ne postaje ocjena: ocjenu upisuje i objavljuje nastavnik. Objavljena se ocjena ne mijenja s postavkom.
- Dok su imena skrivena, umjesto kašnjenja ide samo `withheld: true`. Svi ostali dobivaju `not_found` (C-23).

Pristup i povijest provjerava `db/main/tests/602-assignment-points-rule.sql`, a rute s portom `server/http/points-rule/points-rule.pg.integration.test.ts`.
