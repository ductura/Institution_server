# Pohrana obavijesti

Adapter pretvara vrijeme iz PostgreSQL-a u ISO 8601. Dva RPC-a nad postojećom tablicom `institution.notification` primatelja i ustanovu uzimaju iz sesije. Tablica zadržava prisilni RLS i pristup samo za vlasničku ulogu. Pozivi aplikacijske uloge izvršavaju samo pripadajući RPC.

Stvaranje podsjetnika zaključava primatelja do kraja transakcije. Ako je zaključavanje zauzeto, dohvat vraća postojeće zapise. Ako transakcija ne uspije, zapis podsjetnika se povlači s njom.

Arhiva i odgoda (SRV-OBAV-ARHIVA, SRV-OBAV-ARHIVA-MENTOR): `states.ts` (`withStates`) svakoj listi dodaje stanje njezinih redaka jednim pozivom `institution.notification_states` u istoj transakciji. Koriste ga četiri liste ovdje i mentorska lista u `../mentorship-consultations`; `server/database/index.ts` ga ne izvozi. Arhivirati, odgoditi i vratiti smije se samo vrsta s popisa u `institution.own_notification_for_update` (od migracije 20261221610000 i `mentorship_opened`); nova vrsta je izvan popisa dok njezina lista ne daje stanje (test `server/contracts/notification-kinds.test.ts`).

Obavijesti nastavniku (NF-N-OBAV-SRV, migracija 20261221830000): `listWorkEvents` čita `institution.list_work_event_notifications`. Utišane vrste objavljenog para (`mutedKinds`, `setMutedKinds`) ne prikazuju novije vrste, a pri zapisu ih zadržavaju u istoj transakciji; `mutedKindsAll` i `setMutedKindsAll` rade nad svim vrstama.

Obavijesti studentu o objavi (NF-N-OBJAVA-SRV, migracija 20261222000000): `listCourseAnnouncements` čita `institution.list_course_announcement_notifications` (samo identifikatori: vrsta `course_announcement`, objava kao cilj i kolegij; naslov i tekst se čitaju kroz `student_course_announcements`). Vrsta nije u općem popisu ni u objavljenom paru utišanih vrsta.

Obavijesti o prigovoru na objavljenu procjenu (NF-N-PRIGOVOR-SRV, migracija 20261223210000): `listAssessmentObjections` čita `institution.list_assessment_objection_notifications` (samo identifikatori: vrsta `assessment_objection`, prigovor, zadatak, rad i događaj `filed` nastavniku ili `answered` studentu; tekst se čita kroz rute prigovora). Vrsta nije u općem popisu ni u objavljenom paru utišanih vrsta.

Obavijesti o novoj poruci u razgovoru (PORUKE-SRV, migracija 20261223300000): `listConversationMessages` čita `institution.list_conversation_notifications` (samo identifikatori: vrsta `conversation_message`, razgovor kao cilj i poruka; tekst se čita kroz `conversation_messages`). Dobivaju je ostali članovi razgovora, nikad autor. Vrsta nije u općem popisu ni u utišanim vrstama.
