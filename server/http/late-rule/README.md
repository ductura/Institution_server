# late-rule

HTTP rub pravila zadatka o kasnoj predaji (5-M21-SRV): `teacher.assignment-late-rule.put` i `teacher.assignment-late-rule.get` na `/api/v1/teacher/assignments/{assignmentId}/late-rule` te `student.assignment-late-rule.get` na `/api/v1/student/assignments/{assignmentId}/late-rule`.

- Rub provjerava samo kolačić sesije (401), vrstu sadržaja (415), ograničeno tijelo (400), oblik (422) te oznaku u putanji (404). Tko smije, odlučuje baza (`server/database/late-rule`).
- Port posljedicu normalizira (NFC) i obrezuje; tekst bez vidljivog znaka je 422. `null` znači da nastavnik nije opisao posljedicu.
- Pravilo se samo prikazuje; nijedna ruta ne računa bodove (PG-10).
- Prihvaćen PUT bilježi radnju `deadline_changed`. Greška porta je 503 i prijavljuje se.
- Starije rute `late-submission` i dalje čitaju i pišu isto „dopušteno”, a tekst ostavljaju kakav jest.

Testovi: `index.integration.test.ts` provjerava rub nad lažnim portom i vektorima ugovora, `late-rule.pg.integration.test.ts` rute, port i bazu zajedno.
