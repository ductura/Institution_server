# Alati profila zadatka v1

**Status: ugovor zadatka SRV-ED-PROFIL-ALATI** (`srv-ed-profil-alati`, `Risk: critical`). Izvor je nalog na Ductus#2063 (c.7391293641): serverski dio za ED-CIJELI, stavka 16 (B64, „Alati profila (formula, kod, kemija) nisu u studentskoj ruti”) iz `docs/nalazi/paritet-editor-3.md` (WEB grana `ed/cijeli-editor`) i iz lab BLOK-a c.7345805273. Ugovor je aditivan: tri nove rute, jedan novi stupac sa stalnom zadanom vrijednošću i jedna nova tablica revizijskog traga; nijedna postojeća ruta, polje ni funkcija se ne mijenja. API 1.231.0.

Kod:

- migracija `db/main/migrations/20261221560000_profil_alati.sql`;
- pgTAP `db/main/tests/314-profile-tools.sql`, redci u `002-matrix-coverage.sql`, `030-institution-access-matrix.sql`, `032-institution-assignments.sql` i `080-audit-access-log.sql`;
- rute `server/contracts/routes/assignments.ts` (`teacher.assignment-profile-tools.get` i `.put`) i `server/contracts/routes/student.ts` (`student.assignment-profile-tools.get`), vektori u `server/contracts/vectors/`;
- priključak baze `server/database/profile-tools/`, HTTP rub `server/http/profile-tools.ts`, montiran u `server/server.ts`;
- lažni dev server `packages/test-fakes/dev-server/profile-tools-routes.ts`.

## Alati

Zatvoren skup: `formula` (matematička formula), `code` (blok koda), `chem` (kemijska formula). Popis alata je podskup tog skupa, svaki alat najviše jednom, uvijek u redoslijedu `formula`, `code`, `chem`; `[]` znači da zadatak nema dodatnih alata (samo osnovni alati editora). To je i zadana vrijednost, pa svaki postojeći zadatak i svaki zadatak izrađen putem koji alate ne navodi ostaje kakav je bio.

Alati su pomoć editora, ne pravilo rada: ne ulaze u evidenciju, potvrdu predaje, ocjenu ni izvoz, a promjena ne piše reviziju.

## Rute

| Ruta                                                           | Operacija                              | Tijelo      | Odgovor                |
| -------------------------------------------------------------- | -------------------------------------- | ----------- | ---------------------- |
| `GET /api/v1/teacher/assignments/{assignmentId}/profile-tools` | `teacher.assignment-profile-tools.get` | —           | `{ tools, changedAt }` |
| `PUT /api/v1/teacher/assignments/{assignmentId}/profile-tools` | `teacher.assignment-profile-tools.put` | `{ tools }` | `{ tools, changedAt }` |
| `GET /api/v1/student/assignments/{assignmentId}/profile-tools` | `student.assignment-profile-tools.get` | —           | `{ tools }`            |

- `changedAt` je trenutak zadnje promjene (`Date.toISOString`), `null` ako alati nikad nisu mijenjani.
- `PUT` prima alate bilo kojim redoslijedom, svaki najviše jednom; poslužitelj ih sprema i vraća u kanonskom redoslijedu. Nepoznat ili ponovljen alat, ili tijelo koje nije točno `{ tools }`, daje 422. Isti alati ponovno ne mijenjaju ništa i ne pišu trag. Tijelo najviše 256 B.
- Odbijanja: bez žive sesije 401; svatko bez odnosa, nepostojeći i neispravan zadatak 404 (jedan odgovor za svako odbijanje, C-23); čuvari mutacije i tijela (400, 403, 408, 413, 415) kao na ostalim rutama; neočekivana pogreška ili odgovor izvan ugovora 503.

## Tko smije (C-23)

Pristup nastaje samo iz odnosa, nikad iz uloge (`institution.work_relation` korisnika sesije i zadatka, unutar korisnikove ustanove):

- nastavnik kolegija zadatka (s potvrđenom ulogom nastavnika) ili mentor zadatka mentorstva čita i postavlja alate;
- student kolegija zadatka (otvoreno članstvo) ili student mentorstva čita alate, bez podatka tko ih je i kad postavio;
- administrator, nastavnik drugog kolegija, student drugog kolegija, student koji je napustio kolegij i svi iz druge ustanove dobivaju 404.

## Baza

- `institution.assignment.profile_tools text[] NOT NULL DEFAULT '{}'`, CHECK `institution.is_profile_tools` (poznati alati, svaki jednom, kanonski redoslijed).
- `audit.profile_tools_event`: svaka promjena s autorom i trenutkom, samo dodavanje (okidači odbijaju UPDATE, DELETE i TRUNCATE), RLS prisilan, nijedna druga uloga nema pravo na tablicu.
- `institution.profile_tools_setting(zadatak)` i `institution.set_profile_tools(zadatak, alati)` (nastavnik), `institution.student_profile_tools(zadatak)` (student): SECURITY DEFINER, izvršava ih samo `ductus_app`. Postavljač zaključava redak zadatka (`FOR UPDATE`) i trag piše u istoj transakciji.
- Greške ne nose ulaz: ZD401 bez sesije, ZD403 bez odnosa, ZD422 neispravan ulaz.

## Klijent

WEB (`packages/app/src/host/editor/rules-real/assignment-rules-read.ts`) čita `student.assignment-profile-tools.get` uz `student.assignment-requirements.get` i prikazuje samo stvarno pročitane alate; dok ruta ne odgovori, prikaz ostaje „nedostupno”. Vezivanje klijenta je zaseban WEB zadatak nakon izvatka ugovora.

## Granice

- Kopiranje zadatka (`institution.copy_assignment`, `copy_course_assignments`) alate ne prenosi: kopija počinje bez dodatnih alata. Prijenos je zaseban zadatak.
- Postavka po profilu fakulteta (umjesto po zadatku) nije dio ovog ugovora: profili fakulteta zasad su izmišljeni (WEB-2135), pa se alati postavljaju na zadatku.
