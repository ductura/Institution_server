# points-rule

HTTP rub dviju postavki zadatka o bodovima (OC-9 i OC-45): `teacher.assignment-points-rule.put` i `.get` na `/api/v1/teacher/assignments/{assignmentId}/points-rule`, `student.assignment-points-rule.get` na `/api/v1/student/assignments/{assignmentId}/points-rule` i `teacher.work-points.get` na `/api/v1/teacher/works/{documentId}/points`.

- Rub provjerava kolačić sesije (401), vrstu sadržaja (415), ograničeno tijelo (400), oblik (422) i oznaku u putanji (404). Tko smije i što vrijedi, odlučuju baza i port (`server/database/points-rule`).
- Student dobiva samo pravilo kašnjenja, i prije predaje.
- `teacher.work-points.get` je račun, ne ocjena: nijedna ruta ovdje ne piše i ne objavljuje ocjenu.
- Prihvaćen PUT bilježi radnju `assignment_changed`. Greška porta ili odgovor izvan ugovora je 503 i prijavljuje se.

Testovi: `index.integration.test.ts` provjerava rub nad lažnim portom i vektorima ugovora, `points-rule.pg.integration.test.ts` rute, port i bazu zajedno.
