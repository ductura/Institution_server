# source-rule

HTTP rub dopuštenih vrsta izvora (ED-NOV-16-SRV): `teacher.assignment-source-rule.put` i `teacher.assignment-source-rule.get` na `/api/v1/teacher/assignments/{assignmentId}/source-rule` te `student.assignment-source-rule.get` na `/api/v1/student/assignments/{assignmentId}/source-rule`.

- Rub provjerava samo kolačić sesije (401), vrstu sadržaja (415), ograničeno tijelo (400), oblik (422) te oznaku u putanji (404). Tko smije, odlučuje baza (`server/database/source-rule`).
- Vrste su ključevi `sourceTypeFields` objavljenog formata dokumenta v5 (`ASSIGNMENT_SOURCE_TYPES`). Nepoznata vrsta je 422, a poznate se spremaju redom iz formata.
- Port napomenu normalizira (NFC) i obrezuje; tekst bez vidljivog znaka je 422.
- Pravilo se samo prikazuje; nijedna predaja se zbog njega ne odbija.
- Prihvaćen PUT bilježi radnju `assignment_changed`. Greška porta je 503 i prijavljuje se.

Testovi: `index.integration.test.ts` provjerava rub nad lažnim portom i vektorima ugovora, `source-rule.pg.integration.test.ts` rute, port i bazu zajedno.
