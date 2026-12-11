# Stanje aplikacije (prekidač)

SRV-STANJE-APP (Daniel 10. 12. 2026., Ductus#2064). Jedan prekidač za cijeli sustav: aplikacija radi (`running`) ili je zaustavljena (`stopped`), uz neobaveznu poruku za ljude koji je otvaraju.

- `GET /api/v1/app-state` (`platform.app-state.get`): stanje za ulazni ekran svakog klijenta, bez sesije. Daje stanje, poruku i vrijeme zadnje promjene (`null` prije prve), nikad razlog ni tko je mijenjao. Jedno čitanje vrijedi za sve pozive ovog procesa 5 s (`APP_STATE_CACHE_MS`); neuspjelo čitanje se ne pamti.
- `GET /api/v1/ops/app-state` (`ops.app-state.get`): operater čita stanje (svježe, bez keša) i dnevnik prekidača, najnovijih 50 promjena s razlogom i internim ID-em računa.
- `PUT /api/v1/ops/app-state` (`ops.app-state.put`): operater mijenja stanje. Razlog je obavezan (3–500 znakova) i ostaje samo u dnevniku; poruka je neobavezna (1–280 znakova ili `null`). Isto stanje i poruka daju 409 i ne dodaju redak dnevnika. Svaka promjena je jedan redak dnevnika (`identity.app_state_change`, samo dodavanje). Svaki pokušaj koji dođe do promjene ostavlja i jedan zapis traga `admin.action` operatera (`change_app_state`, ishod `succeeded` ili `failed`), bez razloga i poruke (SIG-OPERATER-TRAG, `server/http/operator-trail.ts`).

Operaterske rute su operaterske putanje (`/api/v1/ops`, koraci 3 i 8 pipelinea), a baza još jednom provjerava operatera (`identity.platform_operator`): svaki drugi račun dobiva 403. Migracija `20261221880000_app_state.sql`, pgTAP `333-app-state.sql`. Montira ih `server/server.ts`.

Prekidač samo bilježi i objavljuje stanje; što klijent prikazuje za „zaustavljeno” odlučuje klijent. Poslužitelj dok je zaustavljen ne odbija druge zahtjeve.
