# submission-contents

HTTP rub elemenata predaje (TEH-54): `student.submission-contents.get` na `/api/v1/student/assignments/{assignmentId}/submission-contents` i `teacher.submission-contents.get` na `/api/v1/teacher/assignments/{assignmentId}/students/{studentId}/submission-contents`.

- Rub provjerava kolačić sesije (401) i oznake u putanji (404). Tko smije, odlučuje baza (`server/database/submission-contents`).
- Potpisana potvrda predaje se ne mijenja; ovo je zaseban popis uz nju, zamrznut u trenutku predaje.
- `contents: null` znači da se elementi te predaje ne znaju, a prazan popis da ih nije bilo.
- Greška porta ili odgovor izvan ugovora je 503 i prijavljuje se.

Testovi: `index.integration.test.ts` provjerava rub nad lažnim portom i vektorima ugovora, `submission-contents.pg.integration.test.ts` rute, port i bazu zajedno.
