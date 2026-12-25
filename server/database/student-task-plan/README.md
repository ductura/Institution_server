# Plan koraka zadatka (baza)

`createStudentTaskPlanPort(withActor)` je port baze za studentov vlastiti plan koraka na jednom zadatku (SRV-STU-PLAN, stu-plan-srv), nad tablicom `institution.student_task_plan` i funkcijama `institution.student_task_plan` i `institution.set_student_task_plan` (migracije 20261225100000 i 20261227970000).

- Korak je `{id, text, done, day?}`; do 20 koraka po zadatku. Plan nikad ne pomiče rok zadatka i nije dokaz ni ocjena.
- Verzija stanja je brojač prihvaćenih upisa (`"0"` dok plan nije upisan). Upis se prihvaća samo na verziji koju je uređaj zadnju pročitao; inače `conflict` i ništa se ne piše.
- Pristup iz odnosa (C-23): samo student tog rada (`institution.work_relation`), dakle otvoreno članstvo u kolegiju zadatka ili aktivno mentorstvo; tablica ima forsirani RLS po sesiji. Nastavnik, mentor, drugi student, završeno mentorstvo, drugi kolegij, druga ustanova i nepoznat zadatak su isti `not_found`.
- `suggest` čita rok (s produljenjem), današnji dan i raspon riječi funkcijom `institution.student_task_plan_basis` i računa plan unatrag u domeni `server/domain/task-plan`. Ništa ne piše.
- Upis odnos provjerava još jednom nakon zadnjeg čekanja (`institution.lock_assignment_student`); utrke su u `task-plan-race.pg.integration.test.ts`.

PgTAP: `db/main/tests/359-student-task-plan.sql`, `510-task-plan-mentored-work.sql` i redci u `030-institution-access-matrix.sql` i `002-matrix-coverage.sql`.
