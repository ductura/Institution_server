# Vlastite sesije

Rute POST-SRV-MOJE-SESIJE (odluka vlasnika 12. 12. 2026., Ductus#2071): prijavljena osoba vidi i zatvara svoje sesije.

- `GET /api/v1/profile/sessions` (`profile.sessions.get`): žive sesije vlastitog računa, trenutna prva i označena, zatim po zadnjoj aktivnosti; svaka s id-em retka, početkom, zadnjom aktivnošću i grubom vrstom preglednika i sustava. Vrstu trenutne sesije čitanje jednom bilježi iz User-Agenta (`device.ts`, samo obitelj s zatvorenog popisa).
- `POST /api/v1/profile/sessions/{sessionId}/close` (`profile.session-close.post`): zatvara jednu drugu sesiju kao odjava; trenutna je 409, tuđa, zatvorena, istekla, nepoznata ili neispravna 404.
- `POST /api/v1/profile/sessions/close-others` (`profile.sessions-close-others.post`): zatvara sve ostale, nikad trenutnu; vraća broj.

Nikad se ne vraća token, puna IP adresa ni otisak preglednika. Svako zatvaranje je zapis `session_revoked` u dnevniku radnji (predmet je zatvorena sesija), koji osoba vidi u vlastitom pregledu dnevnika. Baza: `server/database/profile-sessions`, migracija `20261223320000_profile_sessions.sql`.
