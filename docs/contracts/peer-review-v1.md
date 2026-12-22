# Anonimna recenzija među studentima v1

Zadatak: SRV-V19-RECENZIJA-UGOVOR `v19-recenzija-ugovor` (Ductus#2055, nalog c.7149250861; val 19, `docs/nalazi/val19-razlika.md` u WEB repou, §5 zadatak 10, nalazi V19-9 do V19-11). Prva inačica ugovora objavljena je u API-ju 1.129.0. API 1.353.0 dodaje izbor nastavničkog pregleda pri otvaranju novog kruga.

## Zašto

Komentari i dorada postoje samo između nastavnika i studenta; student čita samo vlastiti rad. Ovdje nastavnik otvara **krug recenzije** uz zadatak: studenti koji su predali rad recenziraju tuđi rad, a ne znaju čiji je, i primaju recenzije svojeg rada, a ne znaju tko ih je napisao. Nastavnik vidi oba kraja.

## Načela

- **Krug** je jedan po zadatku: rok otvaranja i zatvaranja, `reviewsPerStudent` 1 do 3 i 1 do 6 **rubrika** (ključ i jednoredni naziv do 120 točaka koda). Rubrika nije ocjena i nema bodove.
- **Dodjela** je jedna, deterministička (sjeme je `roundId`: isti krug i isti predani radovi daju istu dodjelu), samo među studentima čiji je rad **predan**. Nitko ne recenzira vlastiti rad, nikoja dva studenta ne recenziraju jedno drugo, a svatko recenzira i biva recenziran točno `reviewsPerStudent` puta.
- **Anonimnost je u obliku odgovora, ne u ponašanju poslužitelja.** `student.peer-review-work.get` i `student.peer-reviews-received.get` imaju zatvorene sheme u kojima nema polja osobe, rada, zadatka ni kolegija (`peer-review.test.ts` hoda po shemi i po vektorima). Student u njima vidi samo `taskId` ili `reviewId` onoga na čemu radi.
- **Što recenzent čita nije samo „bez imena”** (pregled #642). Dokument je skup blokova `{kind, text}` i ništa drugo: `kind` je `paragraph`, `heading`, `quote` ili `list_item`; **nema** naslovne stranice, potpisa, atributa, oznaka, identifikatora, autora ni vremena bloka, pa nijedno od toga ne može otkriti autora. Uklanjanje naslovne stranice i potpisa iz predane revizije radi poslužitelj (zahtjev ispod). Tekst koji je autor sam napisao o sebi u tijelu rada pripada autoru i ne traži se.
- **Najmanji broj predanih radova** (pregled #642): bez njega bi uzajamne recenzije otkrile autora (u krugu od dva rada svatko zna čiji je rad čitao). Krug se dodjeljuje tek kad je predanih radova barem `max(5, 2 · reviewsPerStudent + 1)`; inače je **409 `too_few_submissions`** i ništa se ne dodjeljuje. `peer-review.round.get` nastavniku kaže `submittedWorks` i `minSubmissions`, da vidi zašto dodjela ne ide, ne da uspoređuje studente. Funkcija je `peerReviewMinSubmissions` u `server/contracts/routes/peer-review.ts`.
- **Bez ocjene i bez ranga** (V19-11): ništa ne ulazi u ocjenu ni u izvoz ocjene (ocjena ostaje u Merlinu), nema zbroja, prosjeka, poretka po kvaliteti ni sankcije za neodrađenu recenziju. Nema modela ni detektora.
- Svaki predani pokušaj ostaje nepromjenjiv. Novi pokušaj dopušten je samo kad nastavnik vrati recenziju na doradu u moderiranom krugu. Nastavnik je smije **povući** s razlogom; povučena ostaje nastavniku i nestaje iz studentova prikaza.
- **Tuđe, nepoznato i neispravno je isti 404** (C-23): zadatak, krug, recenzija i zadatak recenzije. Autor rada ne dobiva ni zadatak za vlastiti rad.
- Obavijesti nema (OP-V19-7): vrste obavijesti su zatvorene. Samo izmišljeni podaci.

## Rute

Svaka ima 401 `unauthorized`, 404 `not_found`, 503 `unavailable`; mutacije još `MUTATION_GUARD`, a one s tijelom i 415, 400 `invalid_json` i 422 `invalid_input`; odgovori nose `cache-control: no-store`.

| ID rute                              | Metoda i put                                                          | Pristup            | Tko                                                      |
| ------------------------------------ | --------------------------------------------------------------------- | ------------------ | -------------------------------------------------------- |
| `peer-review.round.put`              | `PUT /api/v1/teacher/assignments/{assignmentId}/peer-review`          | `course_teacher`   | nastavnik zadatka                                        |
| `peer-review.round.get`              | `GET` isti put                                                        | `course_teacher`   | nastavnik zadatka                                        |
| `peer-review.allocate.post`          | `POST …/peer-review/allocations`                                      | `course_teacher`   | nastavnik zadatka                                        |
| `peer-review.teacher-overview.get`   | `GET …/peer-review/overview`                                          | `course_teacher`   | nastavnik zadatka (vidi oba kraja, osim za vlastiti rad) |
| `peer-review.review-withdrawal.post` | `POST …/peer-review/reviews/{reviewId}/withdrawal`                    | `course_teacher`   | nastavnik zadatka                                        |
| `student.peer-review-tasks.get`      | `GET /api/v1/student/assignments/{assignmentId}/peer-review/tasks`    | `student_enrolled` | student kolegija                                         |
| `student.peer-review-work.get`       | `GET /api/v1/student/peer-review/tasks/{taskId}/work`                 | `student`          | samo dodijeljeni recenzent                               |
| `student.peer-review.post`           | `POST /api/v1/student/peer-review/tasks/{taskId}/review`              | `student`          | samo dodijeljeni recenzent                               |
| `student.peer-reviews-received.get`  | `GET /api/v1/student/assignments/{assignmentId}/peer-review/received` | `student_enrolled` | student, samo za vlastiti rad                            |

Baza provjerava pristup kroz RLS i RPC.

### Krug (nastavnik)

- `peer-review.round.put`: `{opensAt, dueAt, reviewsPerStudent, rubrics:[{key, label}]}` → `200 {round}`. Trenuci su UTC s milisekundama; `opensAt` mora biti prije `dueAt` i ključevi različiti (inače 422). Ponovno postavljanje zamjenjuje krug samo dok nije dodijeljen; poslije je **409 `already_allocated`**. `key` je kratka riječ malim slovima, brojkama i crticom (do 40 znakova).
- `peer-review.round.get`: `{round|null, state, submittedWorks, minSubmissions}`; `state` je `none`, `not_allocated`, `allocated` (prije `opensAt`), `open` ili `closed` (poslije `dueAt`); `round` nosi i `roundId` i `allocatedAt|null`.
- `peer-review.allocate.post`: bez tijela, `201 {allocated: n}`. **409 `too_few_submissions`** (premalo predanih radova), **409 `already_allocated`**; krug koji ne postoji je 404.
- `peer-review.teacher-overview.get`: `{allocations:[{reviewId|null, reviewer:{id, givenName, familyName}, author:{…}, state}]}`; `state` je `pending`, `submitted` ili `withdrawn`; po prezimenu i imenu recenzenta, pa autora. Nema zbroja po studentu ni poretka po kvaliteti. `reviewId` je potreban za povlačenje i `null` je dok recenzija nije napisana.
- **Nastavnik koji je prije bio student kolegija:** recenzije njegova vlastitog rada i zajedničkog dokumenta tima u kojem jest ili je bio izostavljene su iz `peer-review.teacher-overview.get` i iz podataka o korisnosti, a detalj, odluka i povlačenje za njih su 404. Recenziju koju je sam napisao kao student čita kao i ostale, ali o njoj ne odlučuje: odobrenje, vraćanje i povlačenje su 404. O svima njima odlučuje drugi nastavnik kolegija.
- `peer-review.review-withdrawal.post`: `{reason}` (1 do 600 točaka koda) → `201 {reviewId}`. Već povučena recenzija je **409 `conflict`**; recenzija koja još nije napisana je 404. Povlačenje se ne poništava.

### Recenzent i autor (student)

- `student.peer-review-tasks.get`: `{state, tasks:[{taskId, state, dueAt}]}`; `state` je `disabled` (fakultet je isključio), `none` (nema kruga ili student nema dodjelu: rad koji nije predan se ne dodjeljuje), `open` ili `closed`. Zadaci kruga koji se još nije otvorio ne navode se. `state` zadatka je `pending` ili `submitted`.
- `student.peer-review-work.get`: `{rubrics, document:{blocks:[{kind, text}]}}`; samo dok krug traje i samo dodijeljenom recenzentu; prije otvaranja, poslije roka i svima ostalima (autoru također) 404.
- `student.peer-review.post`: `{byRubric:[{key, text}], general?}`; po jedan tekst (1 do 4000 točaka koda) za svaku rubriku kruga, točno tim ključevima, svaki jednom (inače 422); `general` do 4000 točaka koda. `201 {reviewId}`. Poslije roka **409 `closed`**; druga recenzija istog zadatka **409 `already_reviewed`**.
- `student.peer-reviews-received.get`: `{reviews:[{reviewId, byRubric:[{key, label, text}], general|null, submittedAt}]}`; najstarija prva; bez povučenih; bez kruga ili bez recenzija je prazan popis. Naziv rubrike (`label`) nosi odgovor da student ne treba drugi poziv.

### Moderirani krug (API 1.353.0)

Nastavnik može uključiti pregled recenzija slanjem `moderated: true` pri prvom pozivu `peer-review.round.put`. Zadano je izravno dijeljenje. Izostavljanje polja pri izmjeni čuva prvotni način rada. Pokušaj promjene načina prije dodjele vraća 422 `invalid_input`. Postojeći krugovi i njihov oblik odgovora ostaju nepromijenjeni.

| ID rute                             | Metoda i put                                                                                | Tko                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------- |
| `peer-review.review.get`            | `GET /api/v1/teacher/assignments/{assignmentId}/peer-review/reviews/{reviewId}`             | Nastavnik zadatka       |
| `peer-review.moderation.post`       | `POST /api/v1/teacher/assignments/{assignmentId}/peer-review/reviews/{reviewId}/moderation` | Nastavnik zadatka       |
| `student.peer-review-response.post` | `POST /api/v1/student/assignments/{assignmentId}/peer-review/reviews/{reviewId}/response`   | Autor recenziranog rada |

1. Krug ima `moderated: true`. Nastavnički pregled dodjela uz to vraća `moderation` s vrijednošću `null` prije prvog pokušaja, `awaiting` za recenziju na pregledu, `returned` za vraćenu i `approved` za prihvaćenu recenziju. `reviewId` upućuje na posljednji pokušaj. Nastavnik pojedini pokušaj čita putem `peer-review.review.get`. Dobiva tekst po rubrikama, opći komentar, vrijeme predaje, odluku i eventualno obrazloženje ili autorov odgovor.
2. Nastavnik putem `peer-review.moderation.post` šalje `{"action":"approve"}` ili `{"action":"return","reason":"Obrazloži prijedlog."}`. Razlog ima 1 do 600 znakova i vide ga samo nastavnik i recenzent. Nakon isteka roka dopušteno je odobrenje, a povrat vraća 409 `closed`. Ponovna odluka o istom pokušaju vraća 409 `conflict`.
3. Recenzent na popisu zadataka i uz tekst rada vidi `moderated`, `moderation`, `reviewId`, `byRubric` s nazivima rubrika, `general`, `reason` i `response`. Pri povratu je zadatak opet `pending`. Do roka recenzent može poslati novi pokušaj kroz `student.peer-review.post` uz `previousReviewId` vraćenog pokušaja. Zastarjeli pokušaj vraća 409 `already_reviewed`. Novi pokušaj dobiva vlastiti `reviewId` i ponovno čeka odluku.
4. Autor vidi samo odobrene i nepovučene recenzije. Uz svaku dobiva `moderated: true` i `response`, početno `null`. Putem `student.peer-review-response.post` može jednom poslati `{"response":"Hvala na prijedlogu."}` s 1 do 4000 znakova. Ponovno slanje vraća 409 `conflict`. Odgovor vide nastavnik i recenzent. Recenzent ne dobiva identitet autora. Tekst koji sami sudionici napišu može ih identificirati.

Obje nove operacije slanja vraćaju `201 {reviewId}`. Obrazloženja i odgovori mjere se u Unicodeovim točkama koda.

### Kalibracija i korisnost recenzije (API 1.395.0)

Dopuna kruga (V19-KALIBRACIJA-SRV; uzori: Peerceptiv, Kritik, Eli Review). Nema AI postotka, detektora, zbroja, prosjeka ni poretka; ništa ne ulazi u ocjenu ni izvoz, ne blokira i ne sankcionira.

| Ruta                                          | Tko       | Što                                                                                                                                                                                           |
| --------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `peer-review.calibration-sample.post`         | nastavnik | dodaje ogledni tekst (naslov, tekst do 6000 znakova) s vlastitom razinom 1 do 5 za svaku rubriku kruga; najviše 5 po verziji kruga; do roka                                                   |
| `peer-review.calibration-overview.get`        | nastavnik | rubrike, uzorci s razinama nastavnika, po jedan redak po uzorku i dodijeljenom recenzentu (`rated` je `null` dok ne ocijeni), korisnost po recenziji (`level` je `null` dok autor ne ocijeni) |
| `student.peer-review-calibration.get`         | recenzent | uzorci kruga; razine nastavnika vidi tek za uzorak koji je sam ocijenio; ocjene korisnosti vlastitih recenzija po `taskId`, bez autora                                                        |
| `student.peer-review-calibration-rating.post` | recenzent | jednom ocjenjuje uzorak razinama po rubrici i odmah dobiva razine nastavnika i odstupanje (apsolutna razlika, 0 do 4)                                                                         |
| `student.peer-review-usefulness.post`         | autor     | jednom ocjenjuje korisnost recenzije svojeg rada razinom 1 do 5; samo recenziju koju smije čitati (nije povučena, u moderiranom krugu odobrena)                                               |

- Uzorak je nastavnikov vlastiti ili izmišljen tekst, nikad studentski rad. Pripada verziji kruga koja vrijedi; ako se krug prije dodjele ponovno postavi, stari uzorci se više ne prikazuju.
- Ocjenjivanje uzorka je neobavezno i ne uvjetuje pisanje recenzije. Nakon roka ocjenjivanje je 409 `closed`, čitanje ostaje.
- Polje je `level`, ne `rating`, jer test ugovora zabranjuje nazive ocjene i ranga u rutama recenzije.
- Pristup nastaje iz odnosa (C-23): nastavnik kolegija; student s dodjelom u krugu; autor rada. Tuđe, nepoznato i neispravno je isti 404.
- Tablice (`peer_review_calibration_sample`, `peer_review_calibration_rating`, `peer_review_usefulness`) su samo-dodavanje, s RLS-om i bez prava za `ductus_app`; piše se samo kroz RPC.

#### Pretpostavke (kalibracija)

- Ljestvica je 1 do 5 za sve rubrike; odstupanje po rubrici je apsolutna razlika. Nema prosjeka po recenzentu da se ne bi rangiralo.
- Recenzent ne vidi tuđe ocjene uzoraka; nastavnik vidi retke po imenu, bez poretka po odstupanju.
- Autor ne može ponovno pročitati vlastitu ocjenu korisnosti (nema rute za to); drugi pokušaj je 409 `conflict`.

## Novi kodovi grešaka

| Kod                   | Status | Ključ                      | Kada                                                         |
| --------------------- | ------ | -------------------------- | ------------------------------------------------------------ |
| `already_allocated`   | 409    | `errors.alreadyAllocated`  | krug je dodijeljen pa se ne mijenja ni ne dodjeljuje ponovno |
| `too_few_submissions` | 409    | `errors.tooFewSubmissions` | predanih radova je manje od najmanjeg broja                  |
| `already_reviewed`    | 409    | `errors.alreadyReviewed`   | recenzija tog zadatka je već napisana                        |
| `closed`              | 409    | `errors.closed`            | rok kruga je istekao                                         |

Tekstovi su u `locales/hr.ts` i `locales/en.ts` pod `errors`.

## Zahtjevi za BAZU i RUTE (testovi koji brane anonimnost)

Ugovor ne može sam spriječiti da poslužitelj u dopuštenom polju napiše identitet; zato sljedeći zadaci moraju dodati ove provjere (nazivi su preporuka):

1. **RECENZIJA-BAZA, pgTAP:** `app.peer_review_work` ne vraća `student_id`, `document_id`, ime ni naslovnu stranicu; red potpisa i naslovne stranice predane revizije ne ulazi u rezultat; atributi i vrijeme bloka ne ulaze; recenzent drugog kruga, autor i student drugog kolegija dobivaju prazan rezultat (404). Uz minimum iz opisa zadatka (samorecenzija nemoguća, dodjela ponovljiva, povučena nestaje iz autorova prikaza).
2. **RECENZIJA-BAZA, pgTAP:** `app.allocate_peer_review` odbija krug s manje od `peerReviewMinSubmissions(reviewsPerStudent)` predanih radova i ne zapisuje ništa; ne dodjeljuje dvama studentima da recenziraju jedno drugo.
3. **RECENZIJA-RUTE, domenski test (`anonymise.ts`):** iz predane revizije koja ima naslovnu stranicu, potpis i metapodatke blokova izlaze samo blokovi `{kind, text}`, a niz kojim se pretražuje cijeli JSON odgovora ne nalazi nijedan identifikator osobe, rada ni zadatka; isti test za `student.peer-reviews-received.get`.
4. **RECENZIJA-RUTE:** `allocate` ne vraća ni jednu parnu uzajamnost i daje isti izlaz za isti ulaz; log ne sadrži tekst recenzije.

## Pretpostavke

- Najmanji broj predanih radova je `max(5, 2k + 1)` (k = `reviewsPerStudent`): 2k + 1 je uvjet da dodjela bez samorecenzije i bez uzajamnosti uopće postoji, a 5 da recenzent ne može autora suziti na troje ili manje. Niži prag je odluka vlasnika (OP-V19-5/6 je ne mijenjaju).
- Zatvoreni skup vrsta bloka (`paragraph`, `heading`, `quote`, `list_item`) je najmanji koji pokriva tekst rada; slike i formule se ne šalju recenzentu u ovom valu.
- `reviewId` u pregledu nastavnika i `label` uz rubriku u primljenim recenzijama su polja koja dokument iz zadatka ne navodi, a bez njih povlačenje i prikaz ne rade.
- Bez postotka po članu i bez ikakvog zbroja (OP-V19-1/2 se ne odlučuju ovdje).

- **Ime polja je `rubrics`, ne `criteria`** (i `byRubric`, ne `byCriterion`) kako ga navodi dokument zadatka. Postojeći test `teacher-working-criteria.integration.test.ts` zabranjuje riječ „criteri” u svakom ugovoru koji nije nastavnički (radni kriteriji nastavnika ostaju privatni), a ovi odgovori idu i studentu. WEB koristi ova imena; u sučelju ostaje „rubrika”.

## Otvoreno

- U izravnim krugovima nastavnik nema pristup tekstu recenzije. Pojedinačni dohvat teksta od verzije 1.353.0 dostupan je samo za krugove koji su pri nastanku uključili prethodno odobravanje.
- Pravno mišljenje i DPIA prije čitanja tuđeg rada sa stvarnim studentima (OP-V19-5); do tada samo demo s izmišljenim podacima. Tko vidi recenzenta (OP-V19-6): pretpostavka je nastavnik, ne studenti.
- Obavijest o recenziji nije u valu (OP-V19-7).
