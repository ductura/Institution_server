# server/database/teacher-private-notes

Priključak baze za mentorove privatne bilješke uz odlomak predanog rada (SRV-PREDANO-1, Ductus#2071). Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (`list_private_notes`, `save_private_note`, migracija `20261223410000`).

- Čita i piše samo nastavnik rada, i to samo svoje bilješke; student, drugi nastavnik i nepoznat rad dobivaju isti `not_found`.
- Jedna bilješka po nastavniku, radu i odlomku; odlomak je `nodeId` odlomka (UUID verzije 1 do 8). `save` s `null` briše bilješku.
- Odgovor je zatvoren status, nikad poruka ni SQLSTATE baze. Redak neočekivanog oblika je `unavailable`.
- Ništa ne dira dokument, hash lanac ni dnevnik pristupa.
