# Podaci i profil rada v1

**Status: ugovor zadatka RAD-PROFIL.** Izvor je BLOK Lab-editora na Ductus#2074 (c.7821926002, ED-OGL-2, dijalog „Podaci i profil rada”), a dizajn je potvrdio orkestrator (c.7823297797). Ugovor je aditivan: dodaje tri nove rute, a nijedna postojeća ruta ni polje se ne mijenja. API 1.365.0.

Kod:

- migracija `db/main/migrations/20261224030000_work_profile.sql` (već na `main`): tablica `institution.work_profile`, funkcije `institution.work_profile_of` i `institution.save_work_profile`, okidač `work_rules_choice_clears_export`;
- rute `server/contracts/routes/work-profile.ts`, vektori `server/contracts/vectors/student.work-profile.get.json`, `student.work-profile.patch.json` i `teacher.work-profile.get.json`.

## Polja

| Polje            | Vrsta                                                                                     | Značenje                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `title`          | tekst 1–300 ili `null`                                                                    | naslov na naslovnici                                                                             |
| `author`         | tekst 1–200 ili `null`                                                                    | autor na naslovnici                                                                              |
| `kind`           | `graduate`, `final`, `doctoral`, `specialist`, `seminar`, `project`, `article` ili `null` | vrsta rada, prema popisu iz prototipa                                                            |
| `pattern`        | `auto` ili id strukture (oblik id-a Lekta profila)                                        | uzorak strukture rada                                                                            |
| `exportSettings` | objekt najviše 8 KiB ili `null`                                                           | postavke izvoza; poslužitelj ih sprema, ali ne tumači; `null` su zadane postavke profila pravila |
| `rules`          | `{ mode, profileId }` ili `null`                                                          | izbor pravila, isti kao na `student.work-rules.get`; čitatelj rada dobiva `null`                 |

Dok ništa nije spremljeno, polja su `null`, `pattern` je `auto`, a `rules` je `{ "mode": "unit", "profileId": null }`.

Profil pravila ima samo jedan izvor, izbor pravila rada (`institution.work_rules_choice`, ruta `student.work-rules`). Ova tablica ne čuva drugi `profileId`.

## Rute

| Ruta                                                                               | Operacija                    | Tijelo              | Odgovor   |
| ---------------------------------------------------------------------------------- | ---------------------------- | ------------------- | --------- |
| `GET /api/v1/student/assignments/{assignmentId}/work-profile`                      | `student.work-profile.get`   | —                   | `Profile` |
| `PATCH /api/v1/student/assignments/{assignmentId}/work-profile`                    | `student.work-profile.patch` | dio polja `Profile` | `Profile` |
| `GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/work-profile` | `teacher.work-profile.get`   | —                   | `Profile` |

- `PATCH` mijenja samo navedena polja, a mora navesti barem jedno. Ostala polja i tekst rada ostaju kakvi jesu. `null` briše naslov, autora, vrstu ili postavke izvoza. Tijelo je najviše 12 KiB.
- `rules` u `PATCH` mijenja izbor pravila jednako kao `student.work-rules.put`. Ovdje poslužitelj provjerava pripada li `profileId` katalogu Lekta profila (`LEKTA_PROFILE_IDS`), a baza provjerava samo oblik id-a.
- Promijenjen izbor pravila briše `exportSettings` (postaje `null`), osim ako ih isti `PATCH` ne zadaje. Isto vrijedi kad se pravila mijenjaju preko `student.work-rules.put`, jer to radi okidač u bazi.
- Piše samo student rada. Nastavnik kolegija ili seminarske grupe i mentor (čitatelji rada) samo čitaju preko `teacher.work-profile.get`, a `rules` za njih je `null`, jer je izbor pravila studentov (Daniel 9. 12.). To čitanje ne čita tekst rada i ne piše zapis u dnevnik pristupa (PRODUCT §5, pravilo 17 odnosi se na čitanje sadržaja).
- Odbijanja: bez žive sesije 401; svatko bez odnosa, nepostojeći i neispravan zadatak ili student 404, jedan odgovor za svako odbijanje (C-23); polje izvan oblika, prazan `PATCH`, nepoznato polje, način pravila s profilom koji ne prima ili profil izvan kataloga 422; čuvari mutacije i tijela (400, 403, 408, 413, 415) kao na ostalim rutama; neočekivana pogreška ili odgovor izvan ugovora 503.

## Granice

- Ovaj PR je samo ugovor. HTTP rub i priključak baze dolaze u zasebnom PR-u.
- Izvoz čita `exportSettings` kao neprozirni objekt; njihov oblik određuje editor.
