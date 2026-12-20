# Glasovni komentar uz odlomak v1

Zadatak: GLASOVNI-KOMENTAR-SRV (nalog orkestratora na Ductus#2074, c.7876683662; N-04, D-240). Status: **aditivno, unatrag kompatibilno** (API 1.402.0). Baza je `20261226250000_voice_comment.sql` (tablica `collaboration.voice_comment`, RPC `collaboration.create_voice_comment`, `list_voice_comments`, `voice_comment_audio`, `delete_voice_comment`, `delete_voice_comments`, i ponovno definiran `collaboration.purge_orphan_work_data`).

Nastavnik snima do dvije minute govora uz odlomak studentova rada. Zamišljeno po uzoru na SpeedGrader i Panopto, ali bez njihovih dodataka: bez transkripta, bez postotka umjetne inteligencije i bez detektora.

## Načela

- **Pristup iz odnosa, ne iz uloge** (Ustav C-23). Snima nastavnik zadatka rada; čuju nastavnici zadatka i student koji je vlasnik rada; briše samo nastavnik koji je snimio, dok je još nastavnik zadatka. Odnos se provjerava pri svakom pozivu (`collaboration.actor_role`), pa nastavnik koji izađe iz kolegija odmah gubi i čitanje i pisanje. Svaki drugi student, nepoznata osoba, administrator, nastavnik drugog kolegija i druga ustanova dobivaju isti `404`, kao za nepostojeći rad ili nepostojeću snimku.
- **Osoba, uloga i ustanova nikad nisu u tijelu ni putu.** Uzimaju se iz sesije. Tablica ima prisilni RLS i samo pravilo vlasnika; `ductus_app` nema nikakvo pravo nad tablicom, nego samo izvršava RPC-ove.
- **Do dvije minute.** `durationMs` je 1 do 120 000. Poslužitelj ne dekodira zvuk, pa trajanje navodi klijent; granica veličine (2 MiB) i tip spremnika provjeravaju se iz bajtova.
- **Zvuk iz bajtova.** Dopušteni su `audio/webm`, `audio/ogg` i `audio/mp4` (spremnici koje preglednici snimaju). Potpis spremnika (WebM `1A 45 DF A3`, Ogg `OggS`, MP4 `ftyp` na četvrtom bajtu) mora odgovarati tipu iz zahtjeva; tip koji ne odgovara je `422 invalid_input`. Base64 mora biti kanonski.
- **EU pohrana bez novog pružatelja.** Zvuk je `bytea` u glavnoj bazi (PostgreSQL u EU), kao slika profila i izvori rada. Pružatelj pohrane se ne bira (Q-10), nema novih servisa, tajni ni odlaznih veza.
- **Bez transkripta.** Transkripcija se uvodi samo ako postoji EU pružatelj bez dodatne naplate; takav pružatelj ovdje nije odabran, pa snimka nema transkript (stupca nema; dodaje se aditivno kad se odluči). Pitanje je na Ductus#2074.
- **Bez postotka umjetne inteligencije i bez detektora.** Snimka je nastavnikov komentar, ne mjera ni ocjena.
- **Vremenski zapis.** Odgovor nosi samo petominutni prozor snimanja (`createdWindow`, P-03), nikad točan trenutak. Slušanje ne piše redak u dnevnik pristupa: snimka je nastavnikov komentar, ne studentov tekst.
- **Briše se s radom.** `collaboration.delete_voice_comments(document_id, institution_id)` poziva se kao ostale tablice rada (samo uloga čuvanja podataka), a `purge_orphan_work_data` pronalazi snimke rada kojeg više nema, uz pravnu zadršku kao sve ostalo. Najviše 200 snimki po radu.
- **Samo izmišljeni podaci** u vektorima, fixtureima i testovima. Za stvarne studente funkcija ostaje isključena do DPIA (D-240); u pilotu radi samo s izmišljenim osobama.
- Snimka je nepromjenjiva: ne uređuje se, nego se briše i snimi ponovno, pa zvuk ima trajnu adresu i ETag od SHA-256.

## Rute

| ID rute                        | Metoda   | Put                                                                | Pristup                   | Opis                                                                       |
| ------------------------------ | -------- | ------------------------------------------------------------------ | ------------------------- | -------------------------------------------------------------------------- |
| `work.voice-comments.get`      | `GET`    | `/api/v1/works/{documentId}/voice-comments`                        | `owner_or_course_teacher` | `{voiceComments}` bez zvuka, najstarija prva                               |
| `work.voice-comments.post`     | `POST`   | `/api/v1/works/{documentId}/voice-comments`                        | `course_teacher`          | `{anchor, mediaType, durationMs, audioBase64}` → spremljena snimka (`201`) |
| `work.voice-comment-audio.get` | `GET`    | `/api/v1/works/{documentId}/voice-comments/{voiceCommentId}/audio` | `owner_or_course_teacher` | zvuk kakav je snimljen, `nosniff`, `ETag`, `immutable`                     |
| `work.voice-comment.delete`    | `DELETE` | `/api/v1/works/{documentId}/voice-comments/{voiceCommentId}`       | `course_teacher`          | briše snimku koju je nastavnik snimio; `204`                               |

`voiceComment` = `{id, anchor, mediaType, durationMs, bytes, sha256, own, createdWindow}`. `anchor` je isto sidro odlomka kao u pisanom komentaru. `own` je istina samo za nastavnika koji je snimio.

## Kodovi grešaka

| Status | Kod                      | Kada                                                                                                                                                                 |
| ------ | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401    | `unauthorized`           | nema žive sesije                                                                                                                                                     |
| 404    | `not_found`              | nema odnosa s radom, rada ili snimke nema, snimka je drugog rada, student pokušava snimiti ili obrisati                                                              |
| 413    | `body_too_large`         | tijelo preko granice                                                                                                                                                 |
| 415    | `unsupported_media_type` | `POST` bez `application/json`                                                                                                                                        |
| 400    | `invalid_json`           | tijelo nije JSON                                                                                                                                                     |
| 422    | `invalid_input`          | ključ viška, loše sidro, Base64 koji nije kanonski, tip bez odgovarajućeg potpisa, manje od 16 B ili više od 2 MiB, trajanje izvan 1 do 120 000 ms, 201. snimka rada |
| 503    | `unavailable`            | baza ne odgovara ili odgovor nije po ugovoru                                                                                                                         |

`POST` i `DELETE` imaju i zajedničke greške zaštite promjena (`MUTATION_GUARD`).

## Otvoreno

- **Transkript:** čeka odluku o EU pružatelju bez dodatne naplate (vidi gore).
- **Sučelje (snimanje u pregledniku, reproduktor):** zaseban WEB zadatak; ugovor je izvadak iz `openapi/v1.json`.
- **DPIA (D-240):** prije stvarnih studenata; glas je osobni podatak nastavnika, a za prepoznavanje osobe se nikad ne koristi.
