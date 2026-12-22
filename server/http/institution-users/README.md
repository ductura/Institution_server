# server/http/institution-users

ADM-KOR-1-SRV: popis korisnika ustanove za potvrđenog administratora te ustanove (birač osobe na `/ustanova/korisnici`). Čitač `server/database/institution-users` stoji nad funkcijom `app.institution_users(page, role, state)` (migracija 20261227344000, pgTAP 433), koja odlučuje tko smije čitati (bez sesije ZD401, nitko osim potvrđenog administratora ZD403) i vraća samo ustanovu sesije.

- `GET /api/v1/institution/users` (`institution.users.get`): stranica od 100 osoba, uz neobavezne `page`, `role` i `state`. `total` je točan broj svih koji odgovaraju filtru, i na praznoj stranici.
- Osoba ima id, ime (`null` ako nije poznato), uloge na snazi (`admin`, `network_engineer`, `teacher`, `student`) i stanje. Bez OIB-a, e-pošte i AAI oznake. `lastSignInAt` je uvijek `null` (DAN-581).
- Stanja: `active` ima barem jednu ulogu na snazi; `pending` čeka potvrdu uloge ili još nema ništa; `left` je imao ulogu, imenovanje ili upis, ili je razdužen.
- `left` pokriva dva slučaja. **Odlazak**: osoba je razdužena (`app.offboard_person`) i otad nema ulogu, zahtjev na čekanju ni otvoren upis; takvu osobu nije moguće imenovati administratorom ni mrežnim inženjerom (404), dok ponovno ne dobije ulogu. **Opoziv uloge**: uloga je opozvana ili istekla, a razduženje nije zapisano; takva se osoba smije imenovati. Razliku određuje `institution.has_left` (migracija 20261227460000, pgTAP 445).
- Redoslijed: prezime i ime (hr), osobe bez imena zadnje, pa id.
- Drugi faktor traži zajednička provjera administratorskih ruta (`second-factor-gate.ts`), prije ovog rukovatelja.
- Upit izvan ugovora (nepoznat ili ponovljen parametar, stranica 0) je 422 i baza se ne pita. Bez sesije 401, s druge stranice 403, kvar ili redak izvan ugovora 503 (nikad kraća stranica).
- Uspješno čitanje bilježi se jednom kao `log_read` na ustanovi u zapisniku radnji, bez osoba i bez filtra. Odbijanje se ne bilježi.
- Nije u popisu: administrator aplikacije (osim ako u ustanovi ima i ulogu; tada je naveden samo s tom ulogom) i kandidat iz uvoza koji se nikad nije prijavio (nema račun).

## Pretraga po imenu

`GET /api/v1/institution/users/search` (`institution.users-search.get`) nalazi osobu bez listanja cijelog popisa. Pravo, ustanova, drugi faktor, stanja, uloge, bilježenje i odbijanja isti su kao kod popisa; funkcija je `app.search_institution_users` (migracija 20261227461000, pgTAP 444).

- `name` je obavezan: do 100 znakova, bez kontrolnih znakova, s barem dva znaka osim razmaka i dijakritičkih oznaka. Svaka upisana riječ mora biti dio imena ili prezimena, bilo kojim redom. Tekst je doslovan (`%` i `_` nisu zamjenski znakovi), a velika slova i dijakritici se ne razlikuju.
- `role` i `state` sužavaju kao kod popisa. `appointable=true` izostavlja one koje bi imenovanje svakako odbilo: osobu koja je otišla i administratora koji pita.
- Odgovor je jedna lista od najviše 100 osoba, a `more` kaže da ih odgovara još. Stranica nema: tko traži, dopuni ime.
- `sameName` označuje osobu čije puno ime nosi još netko koga je našla ista pretraga, a `sameNameAndRoles` da taj imenjak ima i iste uloge. Broje se samo osobe koje odgovaraju istom imenu i istim filtrima, i one izvan prvih 100; imenjaka kojeg je filtar izostavio oznaka ne pokazuje.
- Osoba bez poznatog imena ne može se naći pretragom; vidi se samo u popisu.

Tvornica `createInstitutionUsersRoutesFor(main, options)` vraća obje rute; `server/server.ts` ih montira.
