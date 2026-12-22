# Obavijesti u aplikaciji

`GET /api/v1/notifications` vraća stranicu do 50 vlastitih obavijesti. Sljedeća se čita s `?before=<nextBefore>`. `POST /api/v1/notifications/{id}/read` prima prazan zahtjev i vraća 204. Ponavljanje čuva vrijeme prvog označavanja.

Prva stranica može dodati podsjetnik na najbliži otvoreni rok u iduća 24 sata. Studentu vrijedi njegov produljeni rok, a nastavniku rok za sve. Nakon zahtjeva za predaju studentu se za taj zadatak više ne dodaje podsjetnik. `DUCTURA_NOTIFICATION_REMINDER_INTERVAL_SECONDS` određuje razmak između podsjetnika po korisniku. Zadana vrijednost i donja granica su 300 sekundi (P-03).

Rute koriste kolačić sesije i pokreću pripadajući RPC kroz `withActor`. Odredište se otvara kroz njegovu redovitu rutu, koja provjerava pristup.

Obavijesti nastavniku (NF-N-OBAV-SRV): `GET /api/v1/notifications/work-events` vraća vlastite obavijesti o predaji rada, doradi poslanoj na pregled i zahtjevu za mentorstvo, s vrstom, ciljem (zadatak ili zahtjev) i studentom, bez sadržaja rada. Opći popis te vrste izostavlja. Utišavanje svih vrsta je na `/api/v1/notifications/muted-kinds/all`; objavljeni par `muted-kinds` novije vrste ne prikazuje i ne briše.

Obavijesti studentu o objavi (NF-N-OBJAVA-SRV): `GET /api/v1/notifications/course-announcements` vraća vlastite obavijesti vrste `course_announcement` (cilj je objava, uz kolegij), bez naslova i teksta; njih student čita na `/api/v1/student/courses/{courseId}/announcements`. Opći popis (`notifications.list.get`) tu vrstu izostavlja.

`GET /api/v1/notifications/assessment-objections` (NF-N-PRIGOVOR-SRV): obavijesti vrste `assessment_objection`, nastavniku o podnesenom prigovoru (`filed`) i studentu o odgovoru (`answered`); samo identifikatori. Opći popis ih izostavlja.

Obavijesti o novoj poruci u razgovoru (PORUKE-SRV): `GET /api/v1/notifications/conversation-messages` poslužuje `../messages`; opći popis (`notifications.list.get`) vrstu `conversation_message` izostavlja.
`GET /api/v1/notifications/retention-warnings` (NF-S-ROK-BRISANJA-SRV): obavijesti vrste `retention_warning`, studentu 30 dana prije brisanja vlastitog rada po roku čuvanja: rad (`targetId` zadatka, `documentId`) i datum brisanja (`deletesAt`), za poveznicu na arhivu i izvoz. Samo u aplikaciji, bez e-pošte. Opći popis ih izostavlja.

`GET /api/v1/notifications/deadline-requests` (NF-S-PRODULJ-OBAV): obavijesti vrsta `deadline_request_new` (nastavniku rada unutar granice: student je zatražio dulji rok ili kasnu predaju) i `deadline_request_decided` (studentu: nastavnik je zahtjev odobrio ili odbio; povlačenje nikome ne javlja). Zadatak (`targetId`), zahtjev (`requestId`), vrsta zahtjeva, stanje sada, predloženo vrijeme i student; nikad razlog ni odgovor. Uz `archivedAt` i `snoozedUntil`. Opći popis ih izostavlja.

`GET /api/v1/notifications/institution-announcements` (NF-A-OBAVIJEST-SRV): obavijesti vrste `institution_announcement`, svakom računu publike kojoj je administrator ustanove poslao obavijest, s naslovom i tekstom. Šalje se na `../institution-announcements`. Opći popis ih izostavlja.

`GET /api/v1/notifications/digest` (POST-SRV-SAZETAK): sažeci obavijesti vrste `notification_digest`, najviše jedan u razdoblju koje je račun izabrao u osobnim postavkama (`notifications.digest` dnevno ili tjedno, od sata `notifications.digest_hour` u svojoj vremenskoj zoni). Sažetak nosi samo broj nepročitanih obavijesti po skupini, nikad tekst; prazan sažetak ne nastaje. Samo u aplikaciji, bez e-pošte. Opći popis ih izostavlja.

`GET /api/v1/notifications/work-conclusions` (ED-PREDANO-STUDENT-OSVRT-SRV): obavijesti vrsta `work_conclusion_published` i `work_conclusion_withdrawn` studentu vlasniku rada, po jedna za svaku objavu i svako povlačenje završnog osvrta, bez teksta osvrta, nastavnika i razloga. Obavijest o objavi koja je u međuvremenu povučena izostaje. Opći popis ih izostavlja.
