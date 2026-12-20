# server/database/course-rollouts

Port baze uvođenja Ductura predaje po kolegijima (SRV-PIL-UVODJENJE-PO-KOLEGIJIMA, migracija `20261226100000_course_ductura_rollout.sql`).

- `list(token)`: svi kolegiji ustanove iz sesije sa stanjem na dan u Zagrebu (`institution.course_rollouts`); samo potvrđeni administrator.
- `assign(token, courseId, input)`: postavlja datum kolegija (`institution.set_course_rollout`); isti datum ponovno ne piše ništa, drugi povlači stari redak i dodaje novi, pa tablica sama čuva trag.
- `clear(token, courseId)`: briše datum kolegija (`institution.clear_course_rollout`); kolegij je opet „nema datuma” i radi kao dosad.

Nepoznat, tuđ i neispravan kolegij te ispitni rok koji nije važeći rok iste ustanove isti su `not_found`. ZD401, ZD403, ZD404 i ZD422 su ishodi; sve drugo i redak izvan oblika bacaju.
