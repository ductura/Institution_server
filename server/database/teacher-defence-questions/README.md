# server/database/teacher-defence-questions

Priključak baze za mentorova pitanja za obranu predanog rada (SRV-PREDANO-2, Ductus#2071, prijedlog LAB-EDITOR c.7667121802). Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (`create_defence_question`, `list_defence_questions`, migracija `20261223540000`).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- Piše i čita samo nastavnik rada, i to samo svoja pitanja; drugi nastavnik istog rada dobiva prazan popis, a student, nepoznat rad i druga ustanova isti `not_found`.
- Pitanje je uz odlomak (tekstno sidro, kao komentar) ili uz cijeli rad (`null`). Najviše 100 pitanja jednog nastavnika na jednom radu (`invalid`).
- Odgovor je zatvoren status, nikad poruka ni SQLSTATE baze. Redak neočekivanog oblika je `unavailable`.
- Ništa ne dira dokument, hash lanac ni dnevnik pristupa. Pitanja odlaze s radom (`delete_defence_questions` i `purge_orphan_work_data`, samo uloga zadržavanja).
