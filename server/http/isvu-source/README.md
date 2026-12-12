# isvu-source

HTTP rub ruta `institution.isvu-courses.get` i `institution.isvu-roster-imports.post` (SRV-V22-ISVU-POPIS, val 22): administrator ustanove čita popis kolegija probnog ISVU izvora i pregled upisanih studenata jednog kolegija. Potvrda je postojeća `institution.roster-import-confirm.post`. Ugovor izvora: [docs/contracts/isvu-v1.md](../../../docs/contracts/isvu-v1.md); port i sintetički adapter: `server/external/isvu`.

Redoslijed odbijanja: sjednica (401), oblik zahtjeva (422), tko je pozivatelj (403 ako nije potvrđeni administrator), postavka ustanove `off` (404), nepoznat kolegij izvora (404), na kraju riječ baze (404 za tuđi kolegij, kroz `institution.preview_roster_import`). Retci izvora šalju se u isti pregled kao retci datoteke (pišu se kao citirani CSV pa vrijede ista pravila). Te dvije rute nemaju tablicu ni migraciju i ne čitaju ni ne pišu ocjene.

Produkcija: postavka je konstanta `PRODUCTION_ISVU_SETTING` (`off`), pa rute administratora odgovaraju 404, a rute nastavnika 503 `disabled`; `config/faculties/<fakultet>/isvu.json` čita se samo kad je `NODE_ENV` development ili test.

## Izvoz ocjena (NF-N-ISVU-OCJ-SRV)

`grades.ts`: rute `teacher.isvu-grades-preview.post` i `teacher.isvu-grades-confirm.post`. Nastavnik kolegija (nositelj ili nastavnički tim) šalje ocjene koje je sam upisao (`{studentId, grade}`, cijeli broj 1 do 5, najviše 1000 redaka) i dobiva pregled: svaki redak istim redoslijedom, s `rowStatus` `ready` (otvoreni student kolegija kojeg izvor navodi) ili `not_enrolled`, i rok pregleda (30 min). Potvrda `{requestKey}` šalje spremne retke kroz port (`confirmGradeBatch`, `submitGrades`) u istoj transakciji u kojoj baza bilježi potvrdu; isti ključ vraća prvi rezultat (`replayed: true`) i ništa ne šalje ponovno, drugi ključ je 409 `already_confirmed`, istekao ili zaboravljen pregled 410 `import_expired`.

Ductura ocjene ne sprema (PG-10): upisane ocjene žive samo u memoriji procesa (`createGradePreviews`) do isteka ili potvrde i ne preživljavaju ponovno pokretanje. Baza (`institution.isvu_grade_export`, `audit.isvu_grade_export_event`, migracija `20261223030000`) čuva samo tko, kada, kolegij, broj redaka i broj poslanih ocjena, bez vrijednosti, otiska i studenata. Ductura ocjenu ne predlaže, ne računa i ne razvrstava; odgovori nemaju zbirki po ocjeni.

Redoslijed odbijanja: sjednica (401), oblik zahtjeva (422), odnos prema kolegiju u bazi (403 za nastavnika drugog kolegija, administratora i studenta; 404 za kolegij druge ustanove, zadatak drugog kolegija, tuđi ili nepostojeći pregled), probni zadatak (409 `practice_assignment`, nikad se ne izvozi), postavka ustanove `off` (503 `disabled`), nepoznat kolegij izvora (404). Odbijanja nakon odgovora baze vraćaju njezin korak, pa se za njih ništa ne čuva.
