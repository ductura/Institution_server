# server/database/teacher-private-notes

Priključak baze za mentorove privatne bilješke uz odlomak predanog rada (SRV-PREDANO-1, Ductus#2071). Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (`list_private_notes`, `save_private_note`, migracija `20261223470000`).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- Čita i piše samo nastavnik rada, i to samo svoje bilješke; student, drugi nastavnik i nepoznat rad dobivaju isti `not_found`.
- Jedna bilješka po nastavniku, radu i odlomku; odlomak je `nodeId` odlomka (UUID verzije 1 do 8). `save` s `null` briše bilješku.
- Odgovor je zatvoren status, nikad poruka ni SQLSTATE baze. Redak neočekivanog oblika je `unavailable`.
- Ništa ne dira dokument, hash lanac ni dnevnik pristupa.

## Bilješke uz tekst (SRV-PREDANO-5)

`text-notes.ts` je priključak za bilješke uz označeni odlomak predane verzije (migracija `20261223730000`, RPC-ovi `list_text_notes`, `create_text_note`, `update_text_note`, `delete_text_note`, `list_student_text_notes`).

- Nastavnik rada čita i mijenja samo svoje bilješke, po radu i verziji. Promjena nosi `rev`; zastarjeli `rev` je `conflict` (ZD409).
- Student rada dobiva samo potvrđene bilješke vrste `must`, `sugg` ili `praise`, bez autora. Osobna bilješka (`personal`) i nepotvrđeni nacrt (`draft`) nikad ne izlaze; redak takve vrste u studentskom čitanju je `unavailable`.
- Citat na rasponu provjerava HTTP rub prije `create` (baza ne čita dokument).
