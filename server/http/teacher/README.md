# Nastavničke rute (HTTP)

Rub nastavničkih ruta koje nastaju u ovoj mapi.

- `GET` i `PUT /api/v1/teacher/courses/{courseId}/passing-rules` (`teacher.course-passing-rules.get` i `.put`, KOL-SRV-PRAVILA, Ductus#2064): nastavnik čita i unosi „Kako se polaže”. Port je `server/database/course-passing-rules` (migracija 20261221730000).

Ovdje je samo HTTP rub: čitanje s drugog mjesta (`Sec-Fetch-Site` nije `same-origin`) je 403, pisanje prvo prolazi zajedničku zaštitu izmjena; bez sesije 401; neispravan id 404 bez pitanja baze; tijelo izvan ugovora 422 prije baze. Odnos odlučuje baza: tko nije nositelj ni član tima 403, kolegij izvan ustanove ili nepoznat 404, pravila koja baza odbija 422. Odgovor izvan ugovora ili iznimka je 503 i prijavljuje se.
