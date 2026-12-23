# Čitanje dnevnika radnji

Čitač zapisa radnji za rute u `server/http/action-log` (KONZ-CITANJE-SRV). Ugovor je u [docs/contracts/action-log-v1.md](../../../docs/contracts/action-log-v1.md).

1. `scope`: `app.action_log_scope(view, courseId)` preko `withActor` (glavna baza, migracija `20261222030000_action_log_scope.sql`). Opseg dolazi samo iz odnosa pozivatelja: administrator i operater ustanove, nastavnik kolegija, svaki račun o sebi. `ZD401`, `ZD403`, `ZD404` i `ZD422` postaju 401, 403, 404 i 422.
2. `rows`: `public.scoped_action_records` na bazenu čitača baze zapisa (migracija `db/logs/migrations/20261118110000_action_record_scoped_read.sql`). Baza filtrira i maskira retke po pogledu; čitač svaki redak ponovno provjerava (zatvoreni popisi, prozor, redoslijed `seq`, maske pogleda) i odbija cijelu stranicu kod sumnje.
3. `names`: `app.action_log_actor_names(ids)`, samo osoblje ustanove pozivatelja; nepoznat, ponovljen ili netražen redak je greška.
4. `shown`: rad u retku dobiva id koji pozivatelj smije vidjeti (`shownWorkIds` iz `server/database/work-ref`): oznaku dok zadatak skriva imena, inače vlastiti id. U pogledu kolegija redak rada koji se pozivatelju ne smije pokazati izostaje; u pogledima ustanove i operatera zadržava id. Ruta na mjesto izostavljenog retka čita sljedeći, pa je stranica kraća samo na kraju prozora. Pogled vlastitih zapisa se ne mijenja.

pgTAP: `db/main/tests/336-action-log-scope.sql`, `db/logs/tests/080-action-record-scoped-read.sql`; PGlite: `action-log.integration.test.ts`.
