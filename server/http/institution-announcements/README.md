# Obavijest ustanovi (HTTP)

NF-A-OBAVIJEST-SRV (Ductus#2071). Port: `createNotifications` iz `../../database/notifications` (`postInstitutionAnnouncement`), migracija 20261223520000.

- `POST /api/v1/institution/admin/announcements` (`notifications.institution-announcements.post`): potvrđeni administrator ustanove šalje obavijest, samo tekst (naslov 1 do 120 znakova bez prijeloma retka, tekst 1 do 4000), publici iz članstva: svi nastavnici (`teachers`), svi studenti s otvorenim članstvom u kolegiju (`students`), studenti jedne godine studija (`study_year`, `studyYear` 1 do 8) ili studenti jednog kolegija (`course`, `courseId`). Pošiljatelj se nikad ne obavještava. Uspjeh je 200 `{announcementId, recipientCount, emailSentCount, createdAt}`.
- Redoslijed provjera: kolačić sesije (401), vrsta sadržaja (415), ograničeno tijelo (413, 408, 400), strogi JSON (400), oblik tijela po ugovoru (422); podrijetlo je korak 7 cjevovoda. Tko smije, publiku, granicu od 5 obavijesti dnevno po ustanovi i redak u administratorskom dnevniku odlučuje SECURITY DEFINER RPC: tko nije administrator dobiva 403, tuđi ili nepoznat kolegij 404, prazna publika i dosegnuta granica 422.
- E-pošta ide tek nakon upisa, preko `sendAnnouncementEmail` (`../../external/email`), samo na adrese koje daje imenik adresa. Adrese računa se ne pohranjuju (D-73), pa `server.ts` ne daje imenik i ništa se ne šalje; bez `EMAIL_API_KEY` slanje je ionako isključeno. Greška e-pošte ne mijenja odgovor.
- Primatelj obavijest čita na `GET /api/v1/notifications/institution-announcements` (`../notifications`).
