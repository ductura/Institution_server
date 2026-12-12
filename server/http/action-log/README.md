# HTTP za čitanje dnevnika radnji

Četiri rute čitanja zapisa radnji i izvadak za ustanovu (`public.action_record` u bazi zapisa, KONZ-ZAPIS-SRV), KONZ-CITANJE-SRV. Ugovor je u [docs/contracts/action-log-v1.md](../../../docs/contracts/action-log-v1.md).

- `GET /api/v1/ops/action-log` (`ops.action-log.get`): operater, nad vlastitom ustanovom; putanja prolazi korake 3 i 8 cjevovoda.
- `GET /api/v1/institution/action-log` (`institution.action-log.get`): potvrđeni administrator ustanove.
- `GET /api/v1/teacher/courses/{courseId}/action-log` (`teacher.course-action-log.get`): nastavnik kolegija; tuđi, nepostojeći i neispravan kolegij su isti 404.
- `GET /api/v1/student/action-log` (`student.action-log.get`): svaki račun o sebi.

Rukovatelj odbija zahtjev s drugog mjesta, provjerava prozor (`from`, `to`, najviše 31 dan; `after`), pa pita glavnu bazu za opseg (`app.action_log_scope`), bazu zapisa za stranicu (`public.scoped_action_records`, čitač `ductus_logs_reader`) i glavnu bazu za imena osoblja. Redak koji čitač ne može jamčiti, ime koje nije traženo ili odgovor izvan ugovora daju 503, nikad kraću stranicu. Čitanje tuđih zapisa (operater, administrator, nastavnik) nakon odgovora 200 bilježi se kao `log_read` na ustanovi ili kolegiju; čitanje vlastitih zapisa ne bilježi se.

## Izvadak zapisnika radnji za ustanovu (PRAVO-ZAPISNIK-IZVADAK)

`GET /api/v1/institution/action-log/export?from&to&format=csv` (`institution.action-log-export.get`, `export.ts`): potvrđeni administrator ustanove preuzima isti pogled kao `institution.action-log.get` za cijeli prozor (najviše 31 dan) kao jednu CSV datoteku (`zapisnik-radnji-<od>-<do>.csv`; UTF-8 s BOM-om, `;`, CRLF, zaštita od formula). Stupci su polja unosa ugovora (`ACTION_LOG_EXPORT_COLUMNS`, ime u dva stupca), vrijednosti su kodovi ugovora, prazna ćelija je `null`. Rukovatelj čita stranice jednu za drugom istim čitačem (bez nove funkcije u bazi i bez novih prava) i ništa ne šalje dok ne pročita cijeli prozor: redak koji čitač ne može jamčiti daje 503, nikad kraću datoteku; više od `ACTION_LOG_EXPORT_MAX` (50 000) unosa daje 422 `too_large` (traži se kraći prozor). Izvadak se nakon slanja bilježi jednom kao `log_read` na ustanovi.
