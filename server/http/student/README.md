# Studentske rute (HTTP)

Rub studentskih ruta koje nastaju u ovoj mapi.

- `GET /api/v1/student/courses/{courseId}` (`student.course.get`, KOL-SRV-MODEL, Ductus#2064): stranica kolegija za studenta. Zaglavlje (kolegij i metapodaci), studentovi zadaci u kolegiju (retci `student.my-assignments.get`) i „Kako se polaže” (pravila ili `null`). Port je `server/database/course-page` (migracija 20261221720000).

Ovdje je samo HTTP rub: zahtjev s drugog mjesta (`Sec-Fetch-Site` nije `same-origin`) je 403, bez sesije 401, a neispravan, nepoznat ili tuđ kolegij (i nastavnik na studentskoj ruti) isti 404 (C-23). Odgovor izvan ugovora ili iznimka je 503 i prijavljuje se.
