# Otvaranje mentorstva, termini konzultacija i dogovoreni zadaci v1

**Status: PRIMIJENJEN** u SRV-MENTOR-1 `mentorstvo-otvaranje-termini` (`Risk: critical`), API 1.104.0.

Izvori:

- Odluke vlasnika od 23. 11. 2026. za NF-6 (nalog na Ductus#2055, c.7116183714) i potvrda od 24. 11. 2026. („1 da”, ductura/Institution_server#667 c.7117304685) da zapisnik i dopune piše samo mentor za sve radove: (1) zapisnik konzultacija piše i dopunjuje samo mentor, student čita; (4) mentorstvo otvara nastavnik, student ne traži mentora nego vidi odluku i mentora; (6) student smije uz zahtjev za termin priložiti pripremu uz napomenu „zapis o unosu, ne o autorstvu”.
- Nalaz `docs/nalazi/nove-funkcije-6-mentorstvo-konzultacije.md` u `ductura/Institution_front_web_chrome` (MK-7, MK-3, MK-10, MK-5 i otvorena pitanja O1, O2, O4).
- Ustav C-23: pristup nastaje samo iz odnosa (student vlasnik rada, nastavnik rada, mentor), nikad iz uloge same.
- Baza: migracija `db/main/migrations/20261216130000_mentorship_opening_consultations.sql`, pgTAP `db/main/tests/236-mentorship-opening-consultations.sql` i retci u `030-institution-access-matrix.sql`.
- Ugovor ruta: `server/contracts/routes/mentorship-consultations.ts`; vektori u `server/contracts/vectors/`.

## Načelo: samo dodavanje

Postojeće rute ostaju kakve jesu, pa nijedan njihov klijent ne dobiva novo polje ni novo stanje:

- `work.consultation-slots.get|post|patch` i dalje znaju samo `requested`, `countered` i `confirmed`. Zatvoren termin (`withdrawn`, `declined`, `cancelled`) stara ruta izostavlja, a ne broji se ni u 20 otvorenih zahtjeva. `patch` na zatvorenom terminu daje 409. Od API-ja 1.113.0 (SRV-KONZ-STANJA, niže) `post` prima neobveznu temu, a svaki odgovor te rute nosi `topic`.
- `notifications.list.get` izostavlja novu vrstu `mentorship_opened`, kao i `returned_for_revision`. Stranica i kursor računaju se preko svih vrsta, pa stranica može biti kraća. Obavijest se označava pročitanom postojećom rutom `notifications.read.post`.
- `mentorship.requests.post` i ostali koraci studentskog zahtjeva ostaju u kodu (odluka 4 ih ne briše).
- Suženje je namjerno i potvrđeno (odluka 1, 24. 11. 2026.): zapis (`work.consultation-records.post`) i dopune (`work.consultation-additions.post`) za **sve radove**, ne samo u mentorstvu, piše samo nastavnik rada (mentor); student ih čita. Od ove migracije baza studentu na pisanje vraća 404, isto kao za tuđi rad. Oblik zahtjeva i odgovora se ne mijenja. Deklaracija u ugovoru (`x-access: owner_or_course_teacher` i opis rute) zasad ostaje ista, jer provjera `contracts:breaking` svaku promjenu `x-access` i `summary` postojeće rute odbija kao prijelomnu (vidi „Otvoreno za vlasnika”). **WEB:** studentski obrazac zapisa i dopune treba ukloniti; student zapisnik samo čita.

## Rute

| Ruta                                       | Metoda i putanja                                                           | Tko                                | Uspjeh                  |
| ------------------------------------------ | -------------------------------------------------------------------------- | ---------------------------------- | ----------------------- |
| `mentorship.open.post`                     | `POST /api/v1/mentorships`                                                 | potvrđeni nastavnik                | 201 `{ mentorshipId }`  |
| `mentorship.student-mentorships.get`       | `GET /api/v1/student/mentorships`                                          | student                            | 200 `{ mentorships[] }` |
| `notifications.mentorship-opened.list.get` | `GET /api/v1/notifications/mentorship-opened`                              | prijavljeni (vidi samo svoje)      | 200 stranica od 50      |
| `work.consultation-slot-details.get`       | `GET /api/v1/works/{documentId}/consultation-slot-details`                 | student vlasnik ili nastavnik rada | 200 `{ slots[] }`       |
| `work.consultation-slot-requests.post`     | `POST /api/v1/works/{documentId}/consultation-slot-requests`               | student vlasnik                    | 201 termin              |
| `work.consultation-slot-close.post`        | `POST /api/v1/works/{documentId}/consultation-slots/{slotId}/close`        | ovisno o radnji                    | 200 termin              |
| `work.consultation-tasks.get`              | `GET /api/v1/works/{documentId}/consultation-tasks`                        | student vlasnik ili nastavnik rada | 200 `{ tasks[] }`       |
| `work.consultation-tasks.post`             | `POST /api/v1/works/{documentId}/consultation-records/{recordId}/tasks`    | nastavnik rada                     | 201 zadatak             |
| `work.consultation-task-mark.post`         | `POST /api/v1/works/{documentId}/consultation-tasks/{taskId}/mark`         | nastavnik rada                     | 200 zadatak             |
| `work.consultation-task-student-marks.get` | `GET /api/v1/works/{documentId}/consultation-task-student-marks`           | student vlasnik ili nastavnik rada | 200 `{ marks[] }`       |
| `work.consultation-task-student-mark.post` | `POST /api/v1/works/{documentId}/consultation-tasks/{taskId}/student-mark` | student vlasnik                    | 200 oznaka              |

Odbijanja slijede rute uz koje stoje. Tuđe mentorstvo, tuđi zapisnik i tuđi zadatak čitaju se kao 404, kao i nepostojeći. Termin rada bez odnosa daje 403, kao u `work.consultation-slots.*`. Neispravan ID rada ili termina u putanji je 404. Pogreške nikad ne nose ulaz.

### (a) MK-7: nastavnik otvara mentorstvo

Tijelo `{ studentId, workType, topic? }`. `workType` je jedna od četiri vrste završnih radova, a `topic` ima 1 do 300 znakova i nije prazan. Mentorstvo, njegov zadatak i prva verzija nastaju u istoj transakciji, kao pri odobrenju zahtjeva. Student dobiva jednu obavijest vrste `mentorship_opened`. Otvaranje se ne mijenja ni ne briše (`institution.mentorship_opening`).

- 404: pozivatelj nije potvrđen nastavnik; student ne postoji, iz druge je ustanove, nema studentski status ili je sam pozivatelj.
- Studentski status daje zadnja prijava (`identity.student_affiliation`), kao kod upisa kodom. Osoba koja uz njega ima i nastavničku ulogu (asistent na doktoratu) dobiva mentora kao svaki student (IDN-17-SRV, migracija `20261228250000_mentorship_student_status.sql`). Sažetak rute u ugovoru još govori o osobi s nastavničkom ulogom, jer `contracts:breaking` promjenu `summary` odbija; vrijedi ovaj dokument. Račun koji se nije prijavio otkad se status bilježi (migracija `20261221080000_student_affiliation.sql`) nema status, pa do sljedeće prijave vraća 404.
- 409: student već ima otvoreno mentorstvo te vrste.
- 503: fakultet nema pravilo za tu vrstu rada.

`mentorship.student-mentorships.get` vraća studentova otvorena mentorstva, najnovija prva: `assignmentId` (spaja se sa `student.assignments.get`), vrstu, temu otvaranja, mentora i ime mentora (ili `null`) te `openedBy`: `teacher` za otvaranje, `request` za odobren zahtjev. Pozivatelj s potvrđenom ulogom nastavnika bez studentskog statusa dobiva 403; isto vrijedi za vlastite zahtjeve (`mentorship.student-requests.get`).

### (b) MK-3: termin s temom i radnjama zatvaranja

| Radnja     | Tko             | Iz stanja                                            | U stanje    |
| ---------- | --------------- | ---------------------------------------------------- | ----------- |
| `withdraw` | student vlasnik | `requested`                                          | `withdrawn` |
| `decline`  | nastavnik rada  | `requested`                                          | `declined`  |
| `cancel`   | obje strane     | `countered`, `confirmed`, dok je termin u budućnosti | `cancelled` |

Razlog nije obavezan (1 do 600 znakova). Kriva strana dobiva 403, a stanje koje ne dopušta radnju 409. Termin u odgovoru nosi `closing: { by, reason, at }` ili `null` dok je otvoren. Tema zahtjeva ima 1 do 200 znakova.

### (c) MK-10: priprema uz zahtjev

`preparation: { text, changedParagraphs, resolvedComments }`, sva tri polja ili nijedno. Tekst ima do 4000 znakova, a brojke su od 0 do 100 000. Pripremu šalje student, a čitaju je samo student vlasnik i nastavnik rada (kod mentorstva mentor); suradnik na radu i osoba bez odnosa ne vide je. Priprema je **zapis o unosu, ne o autorstvu**: brojke dolaze od studenta, server ih ne računa i iz njih ništa ne zaključuje.

### (d) MK-5: dogovoreni zadaci zapisnika

Zadatke upisuje i označava samo nastavnik rada (mentor), a student ih čita. Zapis najviše ima 20 zadataka (više daje 422), a tekst ima 1 do 500 znakova. Zadatak se ne mijenja ni ne briše. Oznaka „gotovo” ili „nije gotovo” dodaje se kao novi redak, a stanje je zadnja oznaka. Oznaka jednaka trenutačnom stanju ne dodaje ništa. Vremena su zaokružena na cijelu UTC minutu (D-24).

### (e) IDE-R19-SRV: studentova oznaka dogovorenog zadatka (API 1.532.0)

Student rada sam označava dogovoreni zadatak kao napravljen, a mentor to vidi prije iduće konzultacije. Oznaka je zaseban zapis `{ taskId, done, markedAt, markedBy }`: ne mijenja mentorovu oznaku (`done` i `markedAt` u `work.consultation-tasks.get`), a nijedna se ne čita kao druga. Odgovori postojećih ruta ostaju isti.

- Popis nosi redak za svaki dogovoreni zadatak, istim redom kao `work.consultation-tasks.get`; spaja se po `taskId`. Zadatak koji student nije označio ima `done: false`, `markedAt: null` i `markedBy: null`.
- Nova oznaka dodaje se kao redak, a stanje je zadnja. Oznaka jednaka trenutačnom stanju ne dodaje ništa i zadržava vrijeme i ime. Vrijeme je zaokruženo na cijelu UTC minutu (D-24).
- Označava samo student rada (kod zajedničkog rada tima svaki trenutačni član, pa ime kaže koji). Mentor, drugi student, tuđi rad i zadatak drugog rada dobivaju 404.
- Obje strane čitaju isti popis. Iznimka: dok su imena zadatka skrivena (anonimno ocjenjivanje), nastavnik dobiva `markedBy: null` uz isto vrijeme i stanje. `markedBy` je `null` i kad ustanova nema ime.

## Pristup i baza

- Nove tablice `institution.mentorship_opening`, `collaboration.consultation_task` i `collaboration.consultation_task_mark` imaju ENABLE i FORCE RLS. Nijedna runtime uloga ih ne čita ni ne piše izravno, a sve ide kroz RPC (`SECURITY DEFINER`, `search_path = ''`), koje smije izvršavati samo `ductus_app`.
- `collaboration.consultation_task_student_mark` (migracija `20261231080000_consultation_task_student_mark.sql`, pgTAP `560-consultation-task-student-mark.sql`) ima istu zaštitu i samo se dopunjuje.
- Odnos se uvijek provjerava iz rada ili mentorstva (`collaboration.actor_role`, `institution.require_actor`). Uloga sama ne daje pristup.
- Kodovi baze: ZD401 nema sesije, ZD403 nije dopušteno ili ne postoji, ZD409 stanje ne dopušta, ZD422 neispravan ulaz, ZD503 nema pravila fakulteta.

## Lažni poslužitelj

`packages/test-fakes/dev-server/mentorship-consultation-routes.ts` odgovara na svih jedanaest ruta s izmišljenim podacima i istim odbijanjima. Stari lažni rukovatelji termina izostavljaju zatvorene termine. Zapisnik i dopune piše samo nastavnik rada; studentu lažni poslužitelj vraća 404.

## Dopuna 1.113.0: tema na `work.consultation-slots.*` (SRV-KONZ-STANJA)

Zadatak SRV-KONZ-STANJA `konzultacije-tema-povlacenje` (orkestrator, 24. 11. 2026., NF-6 MK-3) traži da stara ruta termina dobije temu, radnje `withdraw`, `decline` i `cancel` i stanja `withdrawn`, `declined` i `cancelled`. Baza sve to već ima (migracija ovog ugovora), pa ovaj korak **ne dira bazu** i nema migracije ni pgTAP-a.

- `work.consultation-slots.post` prima neobvezno polje `topic` (1 do 200 znakova, nije prazno; NFC, kontrolni i bidi znakovi su 422 poslužitelja, kao kod `work.consultation-slot-requests.post`). Granica je ona iz baze (`SLOT_TOPIC_MAX`), ne 280 iz opisa zadatka: šira tema tražila bi promjenu provjere u bazi i odgovora `work.consultation-slot-details.get`. Tijelo ostaje do 1024 bajta, jer je i promjena `x-max-body-bytes` prijelomna; tema od 200 znakova u UTF-8 stane.
- `work.consultation-slots.get|post|patch` u svakom terminu vraćaju `topic` (tekst ili `null`). U shemi je polje neobvezno samo da klijent verzije 1.112.0 ostane ispravan; poslužitelj ga uvijek šalje. Poslužitelj čita termine iz `institution.consultation_slot_details` i zadržava samo otvorena stanja.
- **Radnje i stanja zatvaranja ostaju na postojećim rutama.** Dodavanje grane u tijelo `patch` (`anyOf`) i novih vrijednosti u `state` odgovora `contracts:breaking` odbija kao prijelomno (provjereno prema `origin/migracija/kopija-ductus-backend`: `requestBody/.../anyOf: changed`, `.../state/anyOf: changed`). Po pravilu naloga ugovor ima prednost, a kriterij je ispunjen postojećim ponašanjem:
  - povlačenje (student, samo `requested`), odbijanje (nastavnik, samo `requested`) i otkazivanje (obje strane, `countered` ili `confirmed`, dok je termin u budućnosti), uz razlog do 600 znakova: `work.consultation-slot-close.post`;
  - termini u svim stanjima s temom i zatvaranjem (`closing: { by, reason, at }`): `work.consultation-slot-details.get`;
  - `patch` s `withdraw`, `decline` ili `cancel` i dalje je 422, a `patch` na zatvorenom terminu 409.
- Lažni poslužitelj (`packages/test-fakes/dev-server/consultation-slots.ts`) sprema temu kao i `consultation-slot-requests` i vraća je na sve tri rute.

## Otvoreno za vlasnika

- **Deklaracija pristupa pisanja zapisnika.** Vlasnik je 24. 11. 2026. potvrdio suženje, i ponašanje ga provodi. Promjena `x-access` u `mentor_teacher` i opisa ruta `work.consultation-records.post` i `work.consultation-additions.post` pala je na `contracts:breaking` prema bazi (CI na `19d70cb`: `x-access: changed`, `summary: changed`), jer je provjera zatvorena za svaku promjenu postojeće rute osim `description`, `example(s)` i `title`. Po pravilu naloga pisac ne mijenja ugovor ni provjeru i ne traži iznimku. Treba li deklaraciju promijeniti vlasničkom iznimkom provjere, novom glavnom verzijom ili tako da `x-access` bude izuzet iz provjere?
- **Izbor studenta pri otvaranju.** Nastavnik upisuje `studentId`. Ruta za pretraživanje studenata ustanove nije dio ovog zadatka; klijent ID uzima iz postojećih popisa kolegija.
- **Podsjetnik na termin** (`deadline_reminder`, MK-3) nije dio ovog zadatka.
- **Zatvaranje na staroj ruti (SRV-KONZ-STANJA).** Zadatak traži radnje `withdraw`, `decline` i `cancel` na `work.consultation-slots.patch` i stanja zatvaranja u `.get`, a provjera `contracts:breaking` to odbija. Klijent zasad koristi `work.consultation-slot-close.post` i `work.consultation-slot-details.get`. Treba li to spojiti u staru rutu novom glavnom verzijom ili iznimkom provjere?
- **Granice teme i razloga.** Opis zadatka traži do 280 znakova; baza i ugovor drže temu do 200 i razlog do 600 znakova (SRV-MENTOR-1). Promjena traži migraciju i novu verziju odgovora `consultation-slot-details`.
