# Čitanje dnevnika radnji

Čitač zapisa radnji za rute u `server/http/action-log` (KONZ-CITANJE-SRV). Ugovor je u [docs/contracts/action-log-v1.md](../../../docs/contracts/action-log-v1.md).

1. `scope`: `app.action_log_scope(view, courseId)` preko `withActor` (glavna baza, migracija `20261222030000_action_log_scope.sql`). Opseg dolazi samo iz odnosa pozivatelja: administrator i operater ustanove, nastavnik kolegija, svaki račun o sebi. `ZD401`, `ZD403`, `ZD404` i `ZD422` postaju 401, 403, 404 i 422.
2. `rows`: `public.scoped_action_records` na bazenu čitača baze zapisa (migracija `db/logs/migrations/20261118110000_action_record_scoped_read.sql`). Baza filtrira i maskira retke po pogledu; čitač svaki redak ponovno provjerava (zatvoreni popisi, prozor, redoslijed `seq`, maske pogleda) i odbija cijelu stranicu kod sumnje.
3. `names`: `app.action_log_actor_names(ids)`, samo osoblje ustanove pozivatelja; nepoznat, ponovljen ili netražen redak je greška.

pgTAP: `db/main/tests/336-action-log-scope.sql`, `db/logs/tests/080-action-record-scoped-read.sql`; PGlite: `action-log.integration.test.ts`.
