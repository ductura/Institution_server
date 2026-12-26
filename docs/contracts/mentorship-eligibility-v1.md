# Pravo na zahtjev za mentorstvo (mentorship-eligibility-v1)

Zadatak SRV-MENTOR-PRAVO (Ductus#2071). Odluka vlasnika 12. 12. 2026. (odgovor na BLOK c.7655804752): stavka „Zahtjev za mentorstvo” vidljiva je i dostupna samo studentima zadnje godine prijediplomskog (i integriranog) studija i studentima diplomskog studija. Godina i razina studija dolaze iz AAI atributa ustanove ili iz ISVU-a, ovisno o tome tko podatke daje. To nije posebna kategorija osobnih podataka; DPIA ne treba.

Status: PRIJEDLOG ugovora do neovisnog pregleda (migracija i prava, `Risk: critical`).

## Na žici (API 1.320.0)

| Ruta                                       | Promjena                                                                                                                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profile.me.get`                           | novo polje `mentorshipEligible: boolean`. Server ga uvijek šalje; u shemi je neobavezno jer v1 ne dodaje obavezna polja odgovora. Nikad razina, godina ni trajanje studija. |
| `mentorship.student-mentor-candidates.get` | student bez prava: `403 forbidden` s neobaveznim `reason: "mentorship_not_eligible"`. Nastavnik i dalje dobiva `403 forbidden` bez razloga.                                 |
| `mentorship.requests.post`                 | student bez prava: `404 not_found` s neobaveznim `reason: "mentorship_not_eligible"`, prije nego što se išta zapiše.                                                        |

Klijent (WEB, Design Studio PR #1447) veže `mentorshipEligible` na `mentorshipOpen`. Po `reason` zna zašto je odbijen i sam prikazuje svoju poruku; `reason` nije novi kod greške, pa nema ključa u `errors.*`.

Ostale studentske rute mentorstva (vlastiti zahtjevi, povlačenje, mentorstva) ostaju dostupne: to su studentovi vlastiti podaci i pristup nastaje iz odnosa (C-23), ne iz godine studija.

## Pravilo

`app.actor_mentorship_eligible()` vraća `true` samo kad pozivatelj (iz sesije, nikad iz ulaza) ima pripadnost studenta (`identity.student_affiliation`) i redak `identity.student_study_status` svoje ustanove, te vrijedi:

- `study_level = 'graduate'` (svaka godina diplomskog), ili
- `study_level` je `undergraduate` ili `integrated` i `year_of_study = program_years` (zadnja godina).

Bez retka nitko nema pravo. Dok ni AAI ni ISVU ne daju podatak, redak može potvrditi administrator ustanove (IDN-1-SRV, niže); bez ijednog izvora zahtjev za mentorstvo je zatvoren.

## Izvori (adapteri)

- **AAI@EduHr:** `server/external/srce-auth/study-status.ts` čita tri atributa (`hrEduPersonStudentCategory`, `hrEduPersonStudyYear`, `hrEduPersonStudyDuration`), samo uz pripadnost studenta. AAI@EduHr svaki atribut otpušta samo uz istoimeni scope, pa ih autorizacijski zahtjev stvarnog pružatelja traži sva tri (`SCOPES["aai-eduhr"]` u `oidc.ts`); pružatelj koji scope ne poznaje zanemaruje ga i prijava prolazi bez statusa studija. Razina dolazi iz `hrEduPersonStudentCategory`, čije su vrijednosti zatvoreni šifrarnik registra shema hrEdu (pročitan 12. 12. 2026., www.aaiedu.hr/sheme), oblika „<vrsta studenta>:<vrsta studija>”: za redovite i izvanredne studente preddiplomski sveučilišni i preddiplomski stručni studij daju `undergraduate`, diplomski sveučilišni i specijalistički diplomski stručni `graduate`, integrirani studij `integrated`; doktorski, specijalistički poslijediplomski i pred-bolonjski studij, mirovanje statusa i učenici ne daju razinu. Vrijednost se uspoređuje doslovno (velika i mala slova, razmaci), osim dijakritika: ključevi su u kodu bez njih jer `local/no-hardcoded-text` ne dopušta ne-ASCII slova u kodu poslužitelja, pa se vrijednost uspoređuje nakon NFD rastava i uklanjanja kombinirajućih znakova. Registar nema atribut godine studija ni trajanja programa: `hrEduPersonStudyYear` i `hrEduPersonStudyDuration` su NEPROVJERENO, ulaz pod kojim ih ustanova može otpustiti; inače dolaze iz ISVU-a. Nakon otvaranja sesije login zove `identity.record_login_study_status` (samo `ductus_auth`, sesija po sažetku tokena). Bez atributa briše se samo redak izvora `aai`; redak `isvu` ostaje.
- **ISVU:** tablica prima izvor `isvu`; stvarnog ISVU adaptera još nema (OP-V22-2). Testni podaci su u pgTAP-u i u lažnom OIDC-u (svi demo studenti: `redoviti student:preddiplomski sveučilišni studij`, 3. od 3 godine).
- **Ustanova (IDN-1-SRV, odluka vlasnika 26. 12. 2026.):** rezerva dok AAI i ISVU ne daju podatak. Potvrđeni administrator studentove ustanove potvrđuje razinu, godinu i trajanje studija rutom `institution.study-status.post`, a `institution.study-status.get` pokazuje važeći status, izvor te tko ga je i kada potvrdio (`/api/v1/institution/admin/people/{userId}/study-status`). Sebe nitko ne potvrđuje (403); osoba druge ustanove, nepostojeća i ona bez pripadnosti studenta daju isti 404. Svaka promjena ostaje u `audit.study_confirmation_event`.
  - Podatak iz AAI-ja ili ISVU-a vrijedi odmah i bez ičije radnje: zamjenjuje redak ustanove, a potvrda preko njega je `409`. Kad AAI poslije prestane slati podatak, stara se potvrda ne vraća sama; ustanova potvrđuje ponovno.
  - Potvrda vrijedi do sljedeće potvrde ili podatka iz AAI-ja ili ISVU-a; godina se ne povećava sama.
  - Isti redak čitaju i izvješća ustanove po razini studija i obavijesti ustanove po godini, pa se potvrda računa i ondje.

Neuspjeh zapisa statusa nikad ne ruši prijavu: sesija ostaje, a vrijedi status prethodne prijave.

## Otvoreno za vlasnika

- Jasan `403` kod na `mentorship.requests.post` (`mentorship_not_eligible`) lomi v1 (`contracts:breaking`); zato 404 s razlogom. Pravi 403 kod tek s v2.
- Potvrda imena AAI atributa i vrijednosti razine kod Srca.
