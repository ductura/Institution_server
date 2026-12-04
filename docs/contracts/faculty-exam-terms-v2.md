# Ispitni rokovi fakulteta v2

**Status: ugovor zadatka SRV-ROK-V2** (`srv-rok-v2`, `Risk: critical`). Izvor je odluka vlasnika 4. 12. 2026. („odmah sada”, iznimka od pravila „nove funkcije nakon F4”) i specifikacija na Ductus#2063 (c.7396688421, odlomci 3 i 5, tablica kriterija prihvata); ispitni podaci su u c.7396684518. Ugovor je aditivan: tri nove rute, nijedna postojeća ruta ni oblik odgovora se ne mijenja ([v1](faculty-exam-terms-v1.md) ostaje bajt-isti). API 1.234.0.

Kod:

- migracija `db/main/migrations/20261221590000_rok_fakulteta_v2.sql` (nova; `20261221570000` se ne mijenja);
- pgTAP `db/main/tests/315-faculty-exam-term.sql` (odjeljci v2.1 do v2.16), redci u `030-institution-access-matrix.sql`;
- rute u `server/contracts/routes/faculty-exam-terms.ts`, vektori `server/contracts/vectors/institution.faculty-exam-terms.second.*.json`;
- priključak baze `server/database/faculty-exam-terms/`, HTTP rub `server/http/faculty-exam-terms/` (`createFacultyExamTermV2RoutesFor`), montiran u `server/server.ts`;
- lažni dev server `packages/test-fakes/dev-server/faculty-exam-term-routes.ts`.

## Zašto nova verzija

v1 zna samo prvi dan roka. Student je 10. 2. 2027. vidio sljedeći rok iako zimski traje do 26. 2., a 19. 1. (usred predroka) već idući rok. Zatvoreni TypeBox objekti v1 ne primaju novo polje, a automatsko izdanje svaki novi član postojećeg tipa (i neobavezan) klasificira kao major (`scripts/release/README.md`). Zato v2 ima zasebne rute: nova ruta je minor.

## Rute

| Ruta                                                     | Operacija                                           | Tijelo                                                                                 | Odgovor |
| -------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------- | ------- |
| `GET /api/v1/institution/faculty-exam-terms-v2`          | `institution.faculty-exam-terms.second.get`         | —                                                                                      | 200     |
| `POST /api/v1/institution/faculty-exam-terms-v2`         | `institution.faculty-exam-terms.second.post`        | `{ name, startsOn, endsOn, kind, sourceUrl, granularity?, parentTermId?, scopeNote? }` | 201     |
| `GET /api/v1/institution/faculty-exam-terms-v2/student`  | `institution.faculty-exam-terms.second.student.get` | —                                                                                      | 200     |
| `DELETE /api/v1/institution/faculty-exam-terms/{termId}` | `institution.faculty-exam-terms.delete` (v1)        | —                                                                                      | 204     |

Identifikator rute ne smije sadržavati znamenke (`server/contracts/check.ts`), pa druga verzija nosi riječ `second`, kao `submission.submit-second.post`; putanja nosi `-v2` (zasebna putanja: `/faculty-exam-terms/v2` bi se preklapala s `/{termId}` i ruter je odbija).

### Semantika

- Dani su kalendarski dani u Europe/Zagreb, oba kraja uključiva. `startsOn` i `endsOn` su dani koji postoje, od 2000-01-01 do 2099-12-31, `endsOn` nije prije `startsOn`; jednodnevni rok ima jednake dane. 2000-02-29 je ispravan, 2027-02-29 i obrnuti interval su 422.
- `kind`: `regular`, `preterm` ili `extraordinary`. `granularity`: `period` (zadano) ili `written_window`. Pisani termin (`written_window`) je točno rok s `parentTermId`: razdoblje iste ustanove koje stoji, nije pisani termin ni v1 rok, i čiji dani uključuju dane termina. Razdoblje nema `parentTermId`. Pisani termin smije početi istog dana kao razdoblje.
- `scopeNote`: javna napomena (semestar, studij), 1 do 500 znakova, ista pravila znakova kao naziv. Informacija je, nikad pravo na ispit.
- Isti dan i naziv kao rok koji stoji, s potpuno istim ostatkom (kraj, vrsta, granularnost, roditelj, napomena, izvor), vraća isti `termId` i ništa ne piše. Bilo koja razlika, v1 rok istog dana i naziva ili 501. rok koji stoji je 409. Ispravak je povlačenje i novi unos, nikad izmjena povijesti.
- Roditelj koji je nepoznat, tuđ ili povučen je isti 404; `parentTermId` koji nije UUID ne prolazi zatvorenu shemu i je 422; pisani termin izvan razdoblja ili ispod pisanog termina je 422.
- Povlačenje ide kroz v1 `DELETE`. Povlačenje razdoblja u istoj naredbi povlači njegove pisane termine koji stoje, s istim autorom i vremenom; redci ostaju kao trag. Pisani termin smije se povući sam.
- Pristup je nepromijenjen: unos i popis samo potvrđeni administrator ustanove (inače 403), studentski prikaz samo student ustanove po odnosu (C-23; inače 404), bez sesije 401. Nastavnik ne dobiva novu ovlast zato što su datumi javni.
- Poslužitelj poveznicu nikad ne otvara; nema scrapea ni vanjskog HTTP-a.

### Studentski prikaz

Za dan D u Zagrebu (`institution.zagreb_day(now())`):

- razdoblje je `current` kad `startsOn <= D <= endsOn`, `upcoming` kad `D < startsOn`; završeno i povučeno se nikad ne prikazuje;
- `primary` je prvo razdoblje: aktualno prije budućeg, zatim `startsOn`, `endsOn`, id; `null` kad ga nema;
- `alsoCurrent` su sva ostala aktualna razdoblja istim redom, pa se preklapanja ne skrivaju;
- svako razdoblje nosi svoje aktualne i buduće pisane termine (`writtenWindows`, po danu početka); pisani termin nikad ne konkurira razdoblju;
- v1 rok nema kraj ni vrstu (`endsOn` i `kind` su `null`, „završetak nije evidentiran”): aktualan je samo na svoj prvi dan, budući prije njega, a nakon toga se ne prikazuje; kraj se ne izmišlja.

To su javna ispitna razdoblja fakulteta, ne datum studentova ispita, rok predaje rada ni pravo pristupa ispitu.

## Odnos s v1

v1 i v2 su dvije projekcije istih redaka u `institution.faculty_exam_term`; ništa se ne upisuje dvaput.

- v1 `GET` i v1 `facultyExamTerm` u `student-work.works.get` ostaju start-only i istog oblika; v2 rok u njima ima samo naziv, prvi dan i izvor.
- v1 `POST` za isti dan i naziv vraća isti id samo kad je postojeći rok v1 rok s istim izvorom. Prema v2 roku je 409, pa stari klijent ne može prepisati ni sakriti kraj, vrstu ili pisani termin.
- v2 `GET` prikazuje v1 rok s `endsOn: null`, `kind: null` i `granularity: "period"`.

## Pohrana

Nova migracija dodaje stupce `ends_on`, `kind`, `granularity` (zadano `period`), `parent_id` i `scope_note` u `institution.faculty_exam_term`. Postojeći redci dobivaju `NULL` (v1, kraj nepoznat). Ograničenja: kraj i vrsta zajedno, kraj nije prije početka, pisani termin točno uz roditelja, roditelj iste ustanove (složeni strani ključ `(parent_id, institution_id)`), nije sam sebi roditelj. Okidač `faculty_exam_term_parent` (prije unosa) zaključava roditelja `FOR SHARE` i provjerava da stoji, da je v2 razdoblje i da uključuje dane termina; okidač nepromjenjivosti sada čuva i nove stupce.

RLS ostaje FORCE s politikom vlasnika; `ductus_app` nema prava na tablici. Nove `SECURITY DEFINER` funkcije s praznim `search_path`: `faculty_exam_terms_v2`, `add_faculty_exam_term_v2`, `student_faculty_exam_terms_v2`. `exam_terms_on(day)` (ustanova iz sesije, nikad kao ulaz; test 033) i `zagreb_day` nisu dostupne web procesu (dan bira samo baza). `add_faculty_exam_term` i `withdraw_faculty_exam_term` su zamijenjene (`CREATE OR REPLACE`) uz isti potpis i prava.

`migrate:down` je samo lokalni: odbija se dok postoji ijedan v2 redak (i povučen), jer bi brisanje stupaca bez traga izgubilo kraj, vrstu i pisane termine. Takva baza ide samo naprijed.

## Izdanje

Rute su nove, pa klasifikator izdanja ovu promjenu sam po sebi vodi kao minor (`contracts` i `test-fakes`). Automatsko izdanje je od `contracts-v3.8.0` zaustavljeno na majoru zbog ranijih novih polja u postojećim rutama; to je vlasnička odluka i ovaj ugovor je ne mijenja.
