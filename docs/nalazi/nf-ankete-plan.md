# NF-ANKETE: ankete umjesto Google Formsa (plan)

Zadatak NF-ANKETE `ankete-umjesto-google-forms`, rizik **kritično**. Ovo je prvi korak: **samo plan**. Ovaj dokument ne mijenja kod, shemu, ugovore ni sučelje. Nalog: Ductus#2071, c.7656707773; polazište su zadaci SRV-V18-UPITNIK-BAZA i SRV-V18-UPITNIK-ISPUNJAVANJE.

Granice iz naloga (Daniel 12. 12. 2026.):

- grade se samo kod i testovi s izmišljenim podacima;
- **nema stvarnog slanja e-pošte ni kontakta s vanjskim ispitanicima**; slanje ostaje isključeno dok Daniel ne odluči o D-09;
- prije prvih stvarnih ispitanika obvezni su DPIA i D-55.

## 1. Što već postoji (V18 upitnik kolegija)

Migracija `db/main/migrations/20261219380000_questionnaire.sql`, domena `server/domain/questionnaire/`, adapter `server/database/questionnaire/`, rute `server/http/questionnaires/`, `server/http/questionnaire-responses.ts`, `server/http/questionnaire-export.ts`, ugovori `server/contracts/routes/questionnaire*.ts`, montirano u `server/server.ts` (SRV-V18-UPITNIK-AUTOR, -ISPUNJAVANJE, -IZVOZ).

| Svojstvo                  | Stanje u V18                                                                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adresat                   | samo jedan kolegij (`institution.questionnaire.course_id`)                                                                                                                                     |
| Autor                     | otvoreni nastavnik kolegija (C-23, iz odnosa)                                                                                                                                                  |
| Ispitanik                 | otvoreni student član kolegija, prijavljen preko AAI@EduHr                                                                                                                                     |
| Jedan odgovor po osobi    | `questionnaire_participation` (PK `questionnaire_id, user_id`), advisory lock po paru (upitnik, osoba), `ZD409 already_answered`                                                               |
| Odvojenost sudjelovanja   | list (`questionnaire_response`, `questionnaire_answer`) nema stupac osobe; sudjelovanje nema stupac lista; oba nose samo datum; id lista je slučajni uuid; izvoz redoslijed miješa hashem id-a |
| Pristup tablicama         | forsirani RLS, `ductus_app` nema prava na tablice; čita i piše samo kroz `SECURITY DEFINER` RPC-ove                                                                                            |
| Vrste pitanja             | `single`, `multiple`, `scale`, `number`, `text`; najviše 40 pitanja                                                                                                                            |
| Stanja                    | `draft → open → closed`, samo naprijed; pitanja se mijenjaju samo u nacrtu                                                                                                                     |
| Ručni unos                | nastavnik upisuje papirnati list bez osobe i bez sudjelovanja                                                                                                                                  |
| Izvoz                     | `questionnaire-export-v1`, tek od `QUESTIONNAIRE_EXPORT_MIN_RESPONSES = 5` listova                                                                                                             |
| Što autor nikad ne dobiva | popis sudionika, vezu lista i osobe, zbroj ili rang osobe                                                                                                                                      |

To je dobra jezgra: zahtjevi „AAI, jedan odgovor po osobi, evidencija sudjelovanja odvojena od anonimnih odgovora” već su ispunjeni za kolegij. Ankete ih proširuju, ne zamjenjuju.

## 2. Zahtjevi i gdje se ispunjavaju

| #   | Zahtjev iz naloga                           | Plan                                                                                                               | Korak        |
| --- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------ |
| Z1  | prijava AAI@EduHr                           | ostaje jedini način prijave ispitanika iz ustanove (D-09); lažni OIDC samo lokalno i u CI-ju                       | svi          |
| Z2  | jedan odgovor po osobi                      | isti obrazac kao V18: tablica sudjelovanja s PK (anketa, osoba) i advisory lock                                    | ANK-2        |
| Z3  | sudjelovanje odvojeno od anonimnih odgovora | dvije tablice bez zajedničkog ključa; dodatno zatvaranje kanala povezivanja (§4)                                   | ANK-2, ANK-4 |
| Z4  | adresati: kolegij, grupa                    | tablica adresata ankete; kolegij i seminarska grupa postoje u modelu                                               | ANK-2        |
| Z5  | adresati: godina, studij                    | **u modelu ne postoje** (nema godine studija ni studijskog programa uz osobu); čeka izvor podataka [ANK-O2]        | ANK-8        |
| Z6  | adresat: fakultet                           | ustanova (`identity.institution`); autor po odnosu, ne po ulozi samoj [ANK-O3]                                     | ANK-2        |
| Z7  | vanjski ispitanici e-mailom                 | dira D-09 i auth; gradi se tek po Danielovoj odluci; slanje isključeno konstantom i testom (§6)                    | ANK-6        |
| Z8  | otvorene ankete                             | javna ruta bez prijave i bez osobe; jedan odgovor po osobi tu nije moguć (§7) [ANK-O5]                             | ANK-5        |
| Z9  | bez stvarnih podataka; DPIA/D-55            | samo izmišljeni podaci (`demo-*`, `sim:*`); zastavica ustanove „ankete sa stvarnim ispitanicima” zadano isključena | ANK-2        |

## 3. Model podataka (prijedlog)

Načelo: **aditivno**. V18 tablice, RPC-ovi i rute ostaju i rade isto (contracts:breaking). Upitnik kolegija postaje anketa s jednim adresatom vrste `course`.

Nova tablica `institution.questionnaire_audience`:

| Stupac             | Značenje                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `questionnaire_id` | anketa (FK s `institution_id`, kao u V18)                                                   |
| `institution_id`   | ustanova                                                                                    |
| `kind`             | `course`, `seminar_group`, `institution` (zatvoren skup; `year`, `programme` tek uz ANK-O2) |
| `course_id`        | za `course` i `seminar_group`                                                               |
| `seminar_group_id` | za `seminar_group` (FK `(id, course_id, institution_id)` na `institution.seminar_group`)    |

- CHECK veže `kind` i popunjene stupce; UNIQUE po adresatu; najviše npr. 20 adresata po anketi (imenovana konstanta).
- Adresati se mijenjaju samo dok je anketa nacrt (isti okidač kao za pitanja).
- `institution.questionnaire.course_id` postaje neobavezan tek kad postoji adresat koji nije kolegij; postojeći retci dobivaju adresat `course` u istoj migraciji (prijenos podataka, bez gubitka). Ako se `course_id` ne smije olabaviti, alternativa je zasebna tablica `institution.survey` s istim podtablicama; odluka u ANK-2 po tome što contracts:breaking i pgTAP dopuštaju.
- Forsirani RLS, bez prava za `ductus_app`, retci u `db/main/tests/030-institution-access-matrix.sql` (popis tablica, politika, RPC-ova, plan) u istom PR-u.

Tko (C-23, uvijek iz odnosa):

| Adresat         | Autor (stvara, uređuje nacrt, otvara, zatvara, čita rezultate)                                          | Ispitanik                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `course`        | otvoreni nastavnik tog kolegija                                                                         | otvoreni student član kolegija                                                                                               |
| `seminar_group` | otvoreni nastavnik kolegija ili nastavnik te grupe (`seminar_group_teacher`)                            | otvoreni član te grupe                                                                                                       |
| `institution`   | [ANK-O3] prijedlog: potvrđeni administrator ustanove kao autor ankete; čita samo ankete kojima je autor | svaki student ustanove koji se prijavio barem jednom (postoji `identity.user_account` i upis u barem jedan kolegij ustanove) |

Ispitanik s više adresata (npr. kolegij i grupa istog kolegija) odgovara **jednom**: sudjelovanje je po anketi, ne po adresatu. Rezultati se ne dijele po adresatu ako bi skupina imala manje od praga (§4).

Novi RPC-ovi (`app.*`, `SECURITY DEFINER`, `search_path = ''`, `GRANT EXECUTE` samo `ductus_app`): `set_questionnaire_audience`, `teacher_surveys` (sve ankete kojima je pozivatelj autor), `respondent_surveys` (otvorene ankete na koje pozivatelj smije odgovoriti, bez obzira na adresata), `submit_survey_response` (isti tijek kao `submit_questionnaire_response`, ali provjera prava preko adresata). Greške ostaju `ZD401`, `ZD404`, `ZD409`, `ZD422`; tuđe, nepostojeće i zatvoreno daju isti `ZD404`.

## 4. Anonimnost: što V18 ne zatvara

V18 sprječava povezivanje kroz aplikaciju. Ostaju kanali koje plan mora zatvoriti ili izričito prihvatiti u DPIA-i:

1. **Ista transakcija.** Sudjelovanje i list upisuju se u istoj transakciji, pa redci imaju isti `xmin` (vidi ga svatko s pravom čitanja tablica: vlasnik sheme, sigurnosna kopija, logička replikacija, WAL). Zamrzavanje ga ne briše. `ductus_app` ga ne vidi. Prijedlog: (a) za pilot prihvatiti uz zapis u DPIA-i da operator baze može povezati list i osobu; (b) nakon pilota razmotriti odgođeni upis lista (red čekanja bez osobe, upis u skupinama izmiješanim redoslijedom). Odluka [ANK-O6].
2. **Fizički redoslijed i vrijeme.** Redci se u tablicu upisuju redom pristizanja; datum na obje tablice kod malih skupina sužava izbor. Prijedlog: list ne nosi datum nego samo tjedan (ili ništa), a izvoz i prikaz nikad ne vraćaju redoslijed upisa (V18 već miješa hashem id-a).
3. **Mala skupina.** Prag od 5 listova vrijedi danas samo za izvoz. Prijedlog: isti prag za svaki prikaz rezultata autoru (zbroj po pitanju, raspodjela) i za svaki podskup (adresat, grupa); ispod praga autor vidi samo broj listova.
4. **Slobodni tekst.** Odgovor `text` može otkriti osobu sadržajem. To se tehnički ne zatvara; obrazac pokazuje napomenu ispitaniku prije slanja, a DPIA to navodi.
5. **Brojač sudjelovanja.** Autor smije vidjeti samo ukupan broj sudionika, nikad popis ni vrijeme pojedinog odgovora.
6. **Neanonimna anketa** (npr. prijava za termin, kao u Google Formsu): ne gradi se bez odluke [ANK-O4]. Ako se odobri, to je zasebna vrsta ankete s drugačijom obaviješću ispitaniku, nikad prekidač na postojećoj anketi.

## 5. Ugovori i rute (prijedlog)

Aditivno, uz `inventory`, `version`, `vectors` i ponovno generiran ugovor (`pnpm contracts:generate`). Postojeće V18 rute se ne mijenjaju.

| Operacija (prijedlog)                   | Ruta                                               | Tko                   |
| --------------------------------------- | -------------------------------------------------- | --------------------- |
| `teacher.surveys.get`                   | `GET /api/v1/teacher/surveys`                      | autor                 |
| `teacher.survey-audience.put`           | `PUT /api/v1/teacher/questionnaires/{id}/audience` | autor, samo nacrt     |
| `teacher.survey-summary.get`            | `GET /api/v1/teacher/questionnaires/{id}/summary`  | autor, prag 5         |
| `respondent.surveys.get`                | `GET /api/v1/student/surveys`                      | ispitanik             |
| `respondent.survey-responses.post`      | `POST /api/v1/student/surveys/{id}/responses`      | ispitanik, jednom     |
| `public.survey.get` / `.responses.post` | `GET/POST /api/v1/public/surveys/{token}`          | samo ANK-5, po odluci |

Svaka nova ruta: tanki HTTP adapter, handler u `packages/test-fakes/dev-server`, slučaj u `tests/db/logout-old-cookie.integration.test.ts` (401 bez sesije), retci u `server/contracts/contracts.test.ts` i `tests/contracts/contract-only.test.ts`.

## 6. Vanjski ispitanici e-mailom (D-09, kritično)

Ovo **nije prijava** i ne smije postati prijava. Prijedlog, koji se gradi tek nakon Danielove odluke o D-09 [ANK-O1]:

- Autor upisuje popis adresa; adrese idu u zasebnu tablicu `institution.survey_invitation_address` (samo za slanje), koja se briše najkasnije kad se anketa zatvori.
- Svaki poziv ima jednokratni žeton visoke entropije; u bazi je samo SHA-256 žetona, bez veze prema adresi nakon slanja (sudjelovanje = „žeton potrošen”, kao tablica sudjelovanja bez osobe).
- Žeton otvara **samo** obrazac te jedne ankete i jedno slanje. Ne stvara račun, sesiju ni kolačić, ne daje pristup ničemu drugom, ne vrijedi nakon zatvaranja ankete.
- Slanje: konstanta `SURVEY_EMAIL_SENDING_ENABLED = false` u kodu i test koji pada ako je `true`; nema SMTP adaptera ni ovisnosti dok Daniel ne odluči. P-17/NZ-9 (e-pošta) ionako je zadržan do nakon pilota.
- Pitanje za odluku: je li jednokratna poveznica za anketu u sukobu s pravilom „nema magičnih poveznica ni drugih načina prijave”. Plan tvrdi da nije, jer ne prijavljuje nikoga, ali to odlučuje vlasnik, ne pisac. Do odluke se ANK-6 ne gradi (pravilo o odluci sa statusom PRIJEDLOG).

## 7. Otvorene ankete (bez prijave)

- Javna ruta s neprozirnim žetonom ankete; bez osobe, bez sudjelovanja, bez kolačića.
- Jedan odgovor po osobi **ne može se jamčiti** bez identiteta. Rezultat otvorene ankete autor vidi s oznakom „bez provjere jednog odgovora”. Ograničenje broja zahtjeva (vidi `docs/nalazi/ogranicenje-ip.md`) štiti poslužitelj, ne točnost ankete; IP adresa se ne sprema uz list.
- Javna ruta povećava površinu napada: granice veličine tijela, provjera `Sec-Fetch-Site`/podrijetla, isti `ZD404` za nepostojeće i zatvoreno, bez otkrivanja naslova zatvorene ankete. Treba ODOBRENO i sigurnosni pregled.
- Gradi se tek uz odluku [ANK-O5].

## 8. Koraci (jedan zadatak po PR-u)

| Korak | Sadržaj                                                                                            | Rizik    | Ovisi o        |
| ----- | -------------------------------------------------------------------------------------------------- | -------- | -------------- |
| ANK-1 | ovaj plan                                                                                          | critical | —              |
| ANK-2 | migracija: adresati (`course`, `seminar_group`, `institution`), RPC-ovi, zastavica ustanove, pgTAP | critical | ANK-1, ANK-O3  |
| ANK-3 | rute i ugovori iz §5 (bez javnih), dev-server, testovi ugovora                                     | critical | ANK-2          |
| ANK-4 | zatvaranje kanala iz §4 (prag za sve prikaze, datum lista)                                         | critical | ANK-2, ANK-O6  |
| ANK-5 | otvorene ankete                                                                                    | critical | ANK-O5         |
| ANK-6 | vanjski ispitanici (žetoni, slanje isključeno)                                                     | critical | ANK-O1 (D-09)  |
| ANK-7 | WEB zasloni (nastavnik: adresati, sažetak; student: popis anketa) u `packages/app/src/host/`       | high     | ANK-3, izvadak |
| ANK-8 | godina i studij kao adresati                                                                       | critical | ANK-O2         |

Svaki korak nosi negativne testove: tuđa ustanova i tuđi kolegij daju `ZD404`/404; član druge grupe ne vidi anketu grupe; drugi odgovor iste osobe daje `ZD409`; zatvorena i nacrt anketa daju `ZD404` ispitaniku; ispod praga nema raspodjele; nijedan odgovor rute autoru ne sadrži id osobe ni datum sudjelovanja. Barem jedan test po koraku pada bez izmjene.

## 9. Privatnost i pilot

- Samo izmišljeni ispitanici i tekstovi u testovima, fixtureima i seedu.
- Zastavica ustanove „ankete sa stvarnim ispitanicima” zadano je isključena i mijenja se samo vlasnikovim PR-om; dok je isključena, anketa se može otvoriti samo u demo ustanovi. Uključuje se tek nakon DPIA-e i D-55.
- Čuvanje: listovi i sudjelovanje brišu se po roku koji odredi DPIA; do tada plan predlaže brisanje sudjelovanja 30 dana nakon zatvaranja (listovi ostaju jer nemaju osobu).
- Nema ocjene, ranga ni posljedice za ispitanika iz ankete; nesudjelovanje se nigdje ne prikazuje autoru po osobi.

## 10. Pitanja za vlasnika (Owner queue)

| ID     | Pitanje                                                                                      | Prijedlog plana                                          |
| ------ | -------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| ANK-O1 | Smije li jednokratna poveznica za anketu postojati uz D-09 (nije prijava, ne stvara sesiju)? | da, uz uvjete iz §6; slanje i dalje isključeno do odluke |
| ANK-O2 | Odakle godina studija i studijski program (AAI atribut, ISVU, ručni popis)?                  | čekati izvor; do tada samo kolegij, grupa, ustanova      |
| ANK-O3 | Tko smije autorirati anketu cijele ustanove?                                                 | potvrđeni administrator, čita samo svoje ankete          |
| ANK-O4 | Treba li neanonimna anketa (prijava za termin i sl.)?                                        | ne u pilotu                                              |
| ANK-O5 | Otvorene ankete bez prijave u pilotu?                                                        | ne u pilotu; nakon sigurnosnog pregleda                  |
| ANK-O6 | Prihvaća li se da operator baze može povezati list i osobu (isti `xmin`) do odgođenog upisa? | da za pilot, uz zapis u DPIA-i                           |

## 11. Pretpostavke

- „Godina” u nalogu je godina studija, ne akademska godina (akademsku godinu kolegij već ima u `institution.course.academic_year`).
- „Fakultet” je ustanova (`identity.institution`); podjela unutar ustanove (odsjek) nije u modelu.
- „Anketa” je proširenje V18 upitnika, ne novi proizvod; tekst sučelja koristi riječ „anketa” za sve adresate, a postojeći „upitnik” kolegija ostaje dok WEB ne ujedini nazive.
- Lokalne provjere `pnpm orch:overlap` i `pnpm orch:preflight` u ovom repou ne postoje (S-0.21) i preskočene su.
