# Vlastite sesije

Port vlastitih sesija prijavljene osobe (POST-SRV-MOJE-SESIJE; migracija `20261223320000_profile_sessions.sql`, pgTAP `db/main/tests/351-profile-sessions.sql`). Svaki poziv je jedna `withActor` transakcija nad ključem sesije pozivatelja; baza odlučuje čije su sesije (samo vlastitog računa), pa ne ulazi ni id osobe ni ustanove.

- `read` bilježi grubu vrstu preglednika i sustava trenutne sesije (prva bilješka ostaje), pa čita žive sesije, trenutnu prvu.
- `createSessionDeviceNote` bilježi grubu vrstu preglednika i sustava sesije odmah nakon prijave (SRV-SESIJE-UREDAJ-PRIJAVA; `server/http/auth.ts` je daje prijavi), istom funkcijom `app.note_my_session_device`; greška pripada pozivatelju, a prijava je samo zapiše.
- `close` zatvara jednu drugu živu sesiju vlastitog računa kao odjava; tuđa, zatvorena, istekla ili nepoznata sesija je `not_found`, trenutna `current`.
- `closeOthers` zatvara sve ostale žive sesije vlastitog računa, nikad trenutnu.

Uz zatvaranje vraća aktera (račun, trenutna sesija, uloga) za zapis radnje. Redak izvan očekivanog oblika daje `unavailable`, a kod zatvaranja poništava transakciju.
