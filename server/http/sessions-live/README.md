# HTTP za žive sesije

`GET /api/v1/ops/sessions/live` (`ops.sessions-live.get`) i `GET /api/v1/institution/sessions/live` (`institution.sessions-live.get`), SRV-OP-SESIJE-UZIVO. Ugovor i razlog dvaju vrata su u [docs/contracts/operator-sessions-live.md](../../../docs/contracts/operator-sessions-live.md).

Operaterska putanja prolazi korake 3 i 8 cjevovoda (mreža, popis operatera, drugi faktor) i čita sve ustanove; putanja ustanove čita samo ustanovu pozivatelja, a tko smije (potvrđeni administrator) odlučuje baza. Rukovatelj odbija zahtjev s drugog mjesta, provjerava kursor (`afterIssuedAt` i `afterSessionId`, oba ili nijedan) i odgovor provjerava shemom ugovora; odgovor izvan ugovora ili iznimka daju 503. Svaki odgovor 200 predaje dnevniku događaj `operator.sessions_viewed`, bez čekanja. Odgovor nosi `Cache-Control: no-store`.
