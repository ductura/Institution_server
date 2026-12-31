# source-rule

Port za dopuštene vrste izvora u zadatku (ED-NOV-16-SRV): vrste, kratka napomena i otkad to vrijedi.

- `set` piše nastavnik zadatka (`institution.set_assignment_source_rule`). Isto pravilo ponovno ne mijenja ništa i zadržava vrijeme.
- `read` čita student zadatka (`app.my_assignment_source_rule`), `readAsTeacher` nastavnik zadatka (`app.teacher_assignment_source_rule`). Svi ostali dobivaju `not_found`, kao i za zadatak koji ne postoji (C-23).
- Prazan popis znači da su dopuštene sve vrste. Dok nastavnik ništa ne postavi, `setAt` je `null`.
- Podatak služi samo za upozorenje studentu. Nijedna funkcija predaje ni rada ga ne čita, pa se predaja zbog njega nikad ne odbija.
- Baza provjerava samo oblik imena vrste. Popis vrsta zna format dokumenta, pa nova vrsta ne traži migraciju.

Pristup i povijest provjerava `db/main/tests/558-assignment-source-rule.sql`, a rute s portom `server/http/source-rule/source-rule.pg.integration.test.ts`.
