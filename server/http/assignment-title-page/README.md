# HTTP za naslovnicu vlastitog rada (ED-POCETNI-PAPIR-SRV)

`createAssignmentTitlePageRoutesFor` montira jednu rutu nad portom `server/database/assignment-title-page`.

- `GET /api/v1/student/assignments/{assignmentId}/title-page`: student kolegija ili tekućeg mentorstva čita `{titlePageValues: {university, faculty, workType, mentor, author, place, year}, titlePageRequired}`, i za zadatak bez predloška. `place` je uvijek `null`. Tuđi, nepoznat i neispravan id te završeno mentorstvo su isti 404 (C-23); upit je 422; odgovor izvan ugovora ili iznimka je 503.

Test: `assignment-title-page.integration.test.ts`.
