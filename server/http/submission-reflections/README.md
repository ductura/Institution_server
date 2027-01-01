# submission-reflections

HTTP rub osvrta uz predaju (EF-14): `student.submission-reflections.get` i `student.submission-reflection.post` na `/api/v1/student/assignments/{assignmentId}/submission-reflections` te `teacher.submission-reflections.get` na `/api/v1/teacher/assignments/{assignmentId}/students/{studentId}/submission-reflections`.

- Rub provjerava kolačić sesije (401), tijelo prema ugovoru (400, 408, 413, 415, 422) i oznake u putanji (404). Tko smije, odlučuje baza (`server/database/submission-reflections`).
- Osvrt je neobavezan i ne mijenja ni predaju ni njezinu potvrdu. Predaja ga ima najviše jedan (409 za drugi) i poslije se ne mijenja.
- `requestKey` iz ugovora čuva od dvostrukog upisa: isti ključ s istim sadržajem vraća isti odgovor.
- Greška porta ili odgovor izvan ugovora je 503 i prijavljuje se.

Testovi: `index.integration.test.ts` provjerava rub nad lažnim portom i vektorima ugovora, `submission-reflections.pg.integration.test.ts` rute, port i bazu zajedno.
