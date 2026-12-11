# Objave kolegija (HTTP)

NF-N-OBJAVA-SRV (Ductus#2064). Port: `../../database/course-announcements`, migracija 20261222000000.

- `POST /api/v1/teacher/courses/{courseId}/announcements`: nastavnik objavljuje cijelom kolegiju ili jednoj seminarskoj grupi (`groupId`), po želji kao ispravak ranije objave (`correctsId`). Tijelo izvan ugovora je 422 prije upisa, krivi sadržaj tipa 415, uspjeh 201 `{announcement}`.
- `GET /api/v1/teacher/courses/{courseId}/announcements` i `GET /api/v1/student/courses/{courseId}/announcements`: stranica od 50 objava, najnovije prve, kursor `?before=` i `nextBefore`. Nastavnik čita sve objave kolegija, student objave cijelom kolegiju i vlastitoj grupi.
- Odnos odlučuje baza (C-23): tuđi kolegij, student na nastavničkoj i nastavnik na studentskoj strani dobivaju isti 404; nepoznat kursor je 404, neispravan je 422. GET s druge stranice (`sec-fetch-site`) je 403 prije čitanja.
- Svaki JSON odgovor provjerava se prema ugovoru prije slanja; odgovor izvan ugovora je 503.
- Obavijesti o objavi su na `GET /api/v1/notifications/course-announcements` (`../notifications`).
