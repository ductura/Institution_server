# server/database/work-conclusion

Priključak baze za završni osvrt mentora na predani rad (SRV-PREDANO-4, prijedlog LAB-EDITOR Ductus#2071 c.7667121802). Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (`teacher_work_conclusion`, `save_work_conclusion_draft`, `publish_work_conclusion`, `student_work_conclusion`).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- Nacrt čita i piše samo nastavnik rada koji ga je napisao; drugi nastavnik istog rada vidi samo objavu.
- Objava je moguća tek kad je rad predan; ista objava ponovno ne dodaje ništa, nova je ispravka. Bez nacrta, nepredan rad i istodobna objava su `conflict`.
- `forStudent` vraća samo zadnju objavu studentu vlasniku rada, `null` prije prve objave; nikad nacrt ni autora.
- Odgovor je zatvoren status, nikad poruka ni SQLSTATE baze. Redak neočekivanog oblika je `unavailable`.
- Nema ocjene ni bodova (ocjena ostaje u Merlinu/Studomatu). Ništa ne dira predaju, dokument, hash lanac ni dnevnik pristupa.

SRV-PREDANO-6 (Ductus#2071 c.7667436658, migracija `20261223630000`): `stateForTeacher`, `saveDraftAt`, `publishPackage` i `packageForStudent` nad `teacher_work_conclusion_package`, `save_work_conclusion_draft_rev`, `publish_work_conclusion_package` i `student_work_conclusion_package`.

- Revizija nacrta (`bigint`) dolazi kao tekst i prihvaća se samo kao sigurni cijeli broj; inače `unavailable`.
- Paket mora imati UUID, verziju barem 1, neprazan tekst, trenutak i SHA-256 kao 64 heksadecimalne znamenke; inače `unavailable`.
- Objava uvijek vraća nacrt koji je objavila, zadnji paket i paket ovog poziva.

ARH-C1 (migracija `20261227350000`): `publish` i `publishPackage` uz `expectedSubmissionId` zovu `publish_work_conclusion_for_submission` i `publish_work_conclusion_package_for_submission`, koji pod bravom rada usporede predaju prije upisa; druga predaja je `conflict`.

Uz `requestKey` `publish` zove `collaboration.publish_work_conclusion_for_submission_with_key` (migracija `20261227399500`), po obrascu iz [server/database/README.md](../README.md), „Ključ zahtjeva”. Ključ bez `expectedSubmissionId` ne postoji u ugovoru, pa ga adapter odbija bez upita (`unavailable`).

ARH-C1: `saveDraft` i `saveDraftAt` primaju neobavezni zadnji argument, id predaje koju je nastavnik vidio (`null`: bez predaje). Druga predaja daje `conflict` i nacrt se ne mijenja. Pravila su u [shown-submission](../shown-submission/README.md).
