# Kolegij koji otvara nastavnik (HTTP)

Tri rute NAS-KOLEGIJ-SRV (Ductus#2063, odluka vlasnika 30. 11. 2026.) nad portom `server/database/course-openings` (migracija 20261221280000):

- `POST /api/v1/teacher/course-openings` (`teacher.course-openings.post`): potvrđeni nastavnik otvara kolegij u svojoj ustanovi kao sporednu opciju. Ako ustanova već ima kolegij iste akademske godine i istog imena (bez obzira na velika slova i razmake), odgovor je 200 s tim kolegijem; inače 201 s kodom za upis, koji se vraća samo jednom.
- `GET /api/v1/institution/admin/course-openings` (`institution.admin-course-openings.get`): administrator ustanove vidi otvorene kolegije i njihovo stanje.
- `POST /api/v1/institution/admin/course-openings/{courseId}/resolution` (`institution.admin-course-opening-resolution.post`): administrator kolegij preuzima (`kept`) ili spaja s postojećim (`merged`).
- `POST /api/v1/institution/admin/courses/{courseId}/handover` (`institution.admin-course-handover.post`, ARH-D4, plan ARHITEKTURA-ULOGA O8): administrator ustanove predaje kolegij bilo kojem nastavniku iste ustanove (`holderId`), koji ne mora biti u timu i odmah vidi i već započete radove; stari nositelj izlazi iz tima i gubi mjesto asistenta u istoj transakciji. Rad koji je novi nositelj sam pisao kao student kolegija i dokument tima u kojem je bio ostaju mu zatvoreni. `expectedHolderId` je nositelj kojeg je administrator vidio (`null` kad ga nema); ako je sada netko drugi, odgovor je 409. Ako je `holderId` već nositelj, odgovor je 200 s `handedOver: false` i ništa se ne mijenja (admin trag i dalje bilježi poziv). Predaja sebi, osobi bez važeće uloge nastavnika u ustanovi ili studentu kolegija je 422. Kolegij tuđe ustanove je 404. Ruta traži drugi faktor i upisuje radnju `manage_courses_and_members` u admin trag.

Ovdje je samo HTTP rub: tijelo prema ugovoru (422), neispravan ili tuđ kolegij je 404 (C-23), a odgovor izvan ugovora ili iznimka je 503 i prijavljuje se.
