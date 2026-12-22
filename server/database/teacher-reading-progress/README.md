# server/database/teacher-reading-progress

Priključak baze za napredak čitanja mentora (SRV-PREDANO-3, Ductus#2071 c.7667121802): poglavlja rada koja je nastavnik označio kao pročitana, kao njegova radna bilješka. Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (`list_reading_progress`, `save_reading_progress`, migracija 20261223450000).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- Čita i piše samo nastavnik rada koji je autor; student, drugi nastavnik i nepoznat rad dobivaju isti `not_found`.
- Poglavlje je čvor dokumenta (UUID naslova), nikad tekst. `save` zamjenjuje cijeli skup: poglavlje koje ostaje zadržava `readAt`, novo je pročitano sada, prazan popis briše.
- Odgovor je zatvoren status, nikad poruka ni SQLSTATE baze. Redak neočekivanog oblika, poglavlje dvaput ili spremljeni skup različit od poslanog su `unavailable`.
- Nije `work.reading-place.*` (MK-9, straničnik studenta vlasnika).
- Ništa ne dira dokument, hash lanac ni dnevnik pristupa i iz napretka se ništa ne računa.
