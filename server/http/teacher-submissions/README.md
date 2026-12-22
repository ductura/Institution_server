# Predana verzija za nastavnika

`GET /api/v1/teacher/assignments/{assignmentId}/submissions/{studentId}` vraća tekst predanog JSON dokumenta i metapodatke predaje. Odgovor se ne sprema u predmemoriju. Pristup se provjerava prema odnosu sa zadatkom i radom, a čitanje predanog sadržaja bilježi se u dnevnik pristupa.

`GET /api/v1/teacher/assignments/{assignmentId}/submissions/{studentId}/detail-v2` je druga verzija istog odgovora. Dok su imena u zadatku skrivena, `studentId` je oznaka u zadatku, a `late` je `null`; prva verzija tada odgovara 503.

# Izvoz stanja predaja (NF-N-IZVOZ-SRV)

`GET /api/v1/teacher/assignments/{assignmentId}/status-export?format=csv|xlsx` i `GET /api/v1/teacher/courses/{courseId}/status-export?format=csv|xlsx` daju nastavniku kolegija stanje predaja jednog zadatka ili svih zadataka kolegija kao datoteku. Stupci: (zadatak), prezime, ime, stanje rada riječima, vrijeme predaje (UTC), prije ili nakon roka (s odobrenim produljenjem), produljeni rok i broj zahtjeva za doradu. JMBAG-a nema jer ga ustanova ne vraća. Nema stupaca o podrijetlu, AI-ju, prazninama, vremenu ni ritmu pisanja, a redoslijed (prezime, ime, hrvatska kolacija) daje baza.

- Zahtjev koji nije `same-origin` je 403, bez kolačića 401, a upit koji nije točno `format=csv` ili `format=xlsx` 422.
- Postojeći zadatak ili kolegij ustanove bez odnosa nastavnika kolegija (drugi nastavnik, administrator, student) je 403; nepoznat, neispravan ili tuđi identifikator i probni zadatak su 404.
- CSV: UTF-8 s BOM-om, `;` i CRLF; ćelija koja počinje s `=`, `+`, `-`, `@`, tabom ili CR dobiva apostrof. XLSX: jedan list s tekstom i cijelim brojevima, bez formula i makroa (`status-export-file.ts`).
- Riječi su u `locales` (`statusExport`); svaki izvoz upisuje redak revizijskog traga u istom pozivu baze.
