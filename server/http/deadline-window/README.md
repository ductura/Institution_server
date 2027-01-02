# deadline-window

HTTP rub prozora nakon roka (OC-308): `teacher.assignment-deadline-window.put` i `teacher.assignment-deadline-window.get` na `/api/v1/teacher/assignments/{assignmentId}/deadline-window` te `student.assignment-deadline-window.get` na `/api/v1/student/assignments/{assignmentId}/deadline-window`.

- Rub provjerava kolačić sesije (401), vrstu sadržaja (415), ograničeno tijelo (400), oblik (422) i oznaku u putanji (404). Tko smije i je li promjena još dopuštena (409), odlučuje baza (`server/database/deadline-window`).
- Odgovor nosi sate prozora, rok od kojeg prozor počinje, njegov kraj i otkad vrijedi. Bez prozora su `windowHours` i `closesAt` `null`.
- Prihvaćen PUT bilježi radnju `deadline_changed`. Greška porta ili odgovor izvan ugovora je 503 i prijavljuje se.

Testovi: `index.integration.test.ts` provjerava rub nad lažnim portom i vektorima ugovora, `deadline-window.pg.integration.test.ts` rute, port i bazu zajedno.
