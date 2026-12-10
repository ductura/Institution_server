# Čitanje predane verzije

`createTeacherSubmissionReader` koristi postojeće nastavničke čitače za odnos sa zadatkom i provjeru predaje studenta. Oznaka `late` dolazi iz pohranjene predaje koja koristi rok utvrđen pri zahtjevu.

Čitanje sadržaja ponovno provjerava pristup i bilježi otvaranje. Poslužuje samo spremljene bajtove predane revizije koji odgovaraju sažetku pohranjenom uz predaju.

# Izvoz stanja predaja

`createAssignmentStatusExportReader` i `createCourseStatusExportReader` zovu `app.assignment_status_export` i `app.course_status_export` (migracija `20261221830000`). Baza odlučuje o pristupu i u istom pozivu upisuje redak u `audit.status_export_event`; `forbidden` (postojeći zadatak ili kolegij bez odnosa) odvojen je od `not_found`, a dopušten izvoz bez studenta je prazan popis. Svaki redak se provjerava; redak koji port ne može jamčiti daje `unavailable`, nikad djelomičnu datoteku.
