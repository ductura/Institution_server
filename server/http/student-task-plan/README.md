# Plan koraka zadatka (HTTP)

`GET` i `PUT /api/v1/student/assignments/{assignmentId}/plan` i `GET .../plan/suggestion` (SRV-STU-PLAN, stu-plan-srv): studentov vlastiti plan koraka umjesto localStorage-a (TasksDesk, WeekDesk) i automatski plan unatrag od roka i cilja riječi. Samo HTTP rub; pravila su u bazi (`server/database/student-task-plan`) i domeni (`server/domain/task-plan`).

- Upis je cijeli plan uz `expectedStateVersion`; zastarjela verzija je 409 `conflict` i ništa se ne piše, uređaj plan čita ponovno.
- Plan pripada studentu kolegija zadatka ili studentu aktivnog mentorstva. Nastavnik, mentor, drugi student, drugi kolegij, druga ustanova, nepoznat i neispravan id zadatka čitaju isti 404.
- Prijedlog ništa ne piše; cilj je upit `wordGoal` (1 do 1 000 000), inače raspon riječi zadatka.
