# HTTP za čitanje dnevnika radnji

Četiri rute čitanja zapisa radnji (`public.action_record` u bazi zapisa, KONZ-ZAPIS-SRV), KONZ-CITANJE-SRV. Ugovor je u [docs/contracts/action-log-v1.md](../../../docs/contracts/action-log-v1.md).

- `GET /api/v1/ops/action-log` (`ops.action-log.get`): operater, nad vlastitom ustanovom; putanja prolazi korake 3 i 8 cjevovoda.
- `GET /api/v1/institution/action-log` (`institution.action-log.get`): potvrđeni administrator ustanove.
- `GET /api/v1/teacher/courses/{courseId}/action-log` (`teacher.course-action-log.get`): nastavnik kolegija; tuđi, nepostojeći i neispravan kolegij su isti 404.
- `GET /api/v1/student/action-log` (`student.action-log.get`): svaki račun o sebi.

Rukovatelj odbija zahtjev s drugog mjesta, provjerava prozor (`from`, `to`, najviše 31 dan; `after`), pa pita glavnu bazu za opseg (`app.action_log_scope`), bazu zapisa za stranicu (`public.scoped_action_records`, čitač `ductus_logs_reader`) i glavnu bazu za imena osoblja. Redak koji čitač ne može jamčiti, ime koje nije traženo ili odgovor izvan ugovora daju 503, nikad kraću stranicu. Čitanje tuđih zapisa (operater, administrator, nastavnik) nakon odgovora 200 bilježi se kao `log_read` na ustanovi ili kolegiju; čitanje vlastitih zapisa ne bilježi se.
