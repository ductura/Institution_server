# server/database/teacher-version-reading-progress

Priključak baze za napredak čitanja nastavnika po predanoj verziji rada (SRV-PREDANO-7, Ductus#2071 c.7667436658). To je napredak čitanja iz SRV-PREDANO-3 (`teacher-reading-progress`) vezan i uz verziju: ista radna bilješka nastavnika, ista pravila i granice. Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (`list_version_reading_progress`, `save_version_reading_progress`, migracija 20261223980000).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- Verzija je revizija koju je student predao i nije povukao: živa predaja ili ranija runda vraćena na doradu. Povučena predaja, spremljena nepredana revizija i nepostojeća revizija su isti `not_found` kao tuđi rad.
- Čita i piše samo nastavnik rada koji je autor; student, drugi nastavnik i nepoznat rad dobivaju isti `not_found`.
- Poglavlje je čvor dokumenta (UUID naslova), nikad tekst. `save` zamjenjuje cijeli skup jedne verzije; druga verzija i napredak rada (SRV-PREDANO-3) se ne mijenjaju.
- Odgovor je zatvoren status, nikad poruka ni SQLSTATE baze. Redak neočekivanog oblika, poglavlje dvaput ili spremljeni skup različit od poslanog su `unavailable`.
- Ništa ne dira dokument, hash lanac ni dnevnik pristupa i iz napretka se ništa ne računa.
