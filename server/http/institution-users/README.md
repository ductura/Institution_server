# server/http/institution-users

ADM-KOR-1-SRV: popis korisnika ustanove za potvrđenog administratora te ustanove (birač osobe na `/ustanova/korisnici`). Čitač `server/database/institution-users` stoji nad funkcijom `app.institution_users(page, role, state)` (migracija 20261227344000, pgTAP 433), koja odlučuje tko smije čitati (bez sesije ZD401, nitko osim potvrđenog administratora ZD403) i vraća samo ustanovu sesije.

- `GET /api/v1/institution/users` (`institution.users.get`): stranica od 100 osoba, uz neobavezne `page`, `role` i `state`. `total` je točan broj svih koji odgovaraju filtru, i na praznoj stranici.
- Osoba ima id, ime (`null` ako nije poznato), uloge na snazi (`admin`, `network_engineer`, `teacher`, `student`) i stanje. Bez OIB-a, e-pošte i AAI oznake. `lastSignInAt` je uvijek `null` (DAN-581).
- Stanja: `active` ima barem jednu ulogu na snazi; `pending` čeka potvrdu uloge ili još nema ništa; `left` je imao ulogu, imenovanje ili upis, ili je razdužen.
- `left` pokriva dva slučaja. **Odlazak**: osoba je razdužena (`app.offboard_person`) i otad nema ulogu, zahtjev na čekanju ni otvoren upis; takvu osobu nije moguće imenovati administratorom ni mrežnim inženjerom (404), dok ponovno ne dobije ulogu. **Opoziv uloge**: uloga je opozvana ili istekla, a razduženje nije zapisano; takva se osoba smije imenovati. Razliku određuje `institution.has_left` (migracija 20261227382000, pgTAP 445).
- Redoslijed: prezime i ime (hr), osobe bez imena zadnje, pa id.
- Drugi faktor traži zajednička provjera administratorskih ruta (`second-factor-gate.ts`), prije ovog rukovatelja.
- Upit izvan ugovora (nepoznat ili ponovljen parametar, stranica 0) je 422 i baza se ne pita. Bez sesije 401, s druge stranice 403, kvar ili redak izvan ugovora 503 (nikad kraća stranica).
- Uspješno čitanje bilježi se jednom kao `log_read` na ustanovi u zapisniku radnji, bez osoba i bez filtra. Odbijanje se ne bilježi.
- Nije u popisu: administrator aplikacije (osim ako u ustanovi ima i ulogu; tada je naveden samo s tom ulogom) i kandidat iz uvoza koji se nikad nije prijavio (nema račun).

Tvornica `createInstitutionUsersRoutesFor(main, options)` vraća rutu; `server/server.ts` je montira.
