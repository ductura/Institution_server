# Plan koraka zadatka (baza)

`createStudentTaskPlanPort(withActor)` je port baze za studentov vlastiti plan koraka na jednom zadatku (SRV-STU-PLAN, stu-plan-srv), nad tablicom `institution.student_task_plan` i funkcijama `institution.student_task_plan` i `institution.set_student_task_plan` (migracija 20261225100000).

- Korak je `{id, text, done, day?}`; do 20 koraka po zadatku. Plan nikad ne pomiče rok zadatka i nije dokaz ni ocjena.
- Verzija stanja je brojač prihvaćenih upisa (`"0"` dok plan nije upisan). Upis se prihvaća samo na verziji koju je uređaj zadnju pročitao; inače `conflict` i ništa se ne piše.
- Pristup iz odnosa (C-23): samo otvoreno studentsko članstvo kolegija zadatka; tablica ima forsirani RLS po sesiji. Nastavnik, drugi kolegij, druga ustanova i nepoznat zadatak su isti `not_found`.
- `suggest` čita rok (s produljenjem), današnji dan i raspon riječi istom funkcijom kao tempo pisanja (`institution.student_writing_pace`) i računa plan unatrag u domeni `server/domain/task-plan`. Ništa ne piše.

PgTAP: `db/main/tests/359-student-task-plan.sql` i redci u `030-institution-access-matrix.sql` i `002-matrix-coverage.sql`.
