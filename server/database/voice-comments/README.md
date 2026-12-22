# voice-comments

Pristup bazi za glasovni komentar nastavnika uz odlomak rada (GLASOVNI-KOMENTAR-SRV, Ductus#2074, N-04, D-240). Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (migracija `20261226270000`); RPC-ovi odlučuju tko smije (snima nastavnik zadatka, čuju nastavnici zadatka i student vlasnik rada, briše samo autor), a ovdje se ništa ne piše u dokument. Odgovor je zatvoren status, nikad poruka baze ni SQLSTATE: `ZD401` je `unauthenticated`, `ZD403` `not_found` (isti odgovor za tuđe, nepostojeće i bez odnosa, C-23), `ZD422` `invalid`, ostalo `unavailable`. Brisanje ide samo kroz rad kojem snimka pripada.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

Uz `requestKey` (ARH-S9b) komentar stvara `collaboration.create_voice_comment_with_key` (migracija `20261227392100`), po obrascu iz [server/database/README.md](../README.md), „Ključ zahtjeva”. Ponovljen zahtjev ne sprema drugu snimku.
