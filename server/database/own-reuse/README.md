# own-reuse

Port za usporedbu rada s vlastitim ranije predanim radom (ED-NOV-05-SRV): zapisi obaju radova ili nijedan.

- `readSources` čita `app.read_own_reuse_sources`. Pristup odlučuje baza: oba rada moraju pripadati studentu prijave, u istoj ustanovi, a raniji mora imati važeću predaju stariju od predaje drugoga.
- Nastavnik, mentor, drugi student, rad koji piše tim i nepostojeći rad daju isti `not_found` (C-23).
- `not_text` (slajdovi ili tablica) doznaje samo vlasnik obaju radova.
- Neispravan redak je `unavailable`, nikad djelomičan odgovor.

Pristup provjerava `db/main/tests/564-own-reuse-sources.sql`, a rutu s portom `server/http/own-reuse/own-reuse.pg.integration.test.ts`.
