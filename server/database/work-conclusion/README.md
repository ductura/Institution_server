# server/database/work-conclusion

Priključak baze za završni osvrt mentora na predani rad (SRV-PREDANO-4, prijedlog LAB-EDITOR Ductus#2071 c.7667121802). Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (`teacher_work_conclusion`, `save_work_conclusion_draft`, `publish_work_conclusion`, `student_work_conclusion`).

- Nacrt čita i piše samo nastavnik rada koji ga je napisao; drugi nastavnik istog rada vidi samo objavu.
- Objava je moguća tek kad je rad predan; ista objava ponovno ne dodaje ništa, nova je ispravka. Bez nacrta, nepredan rad i istodobna objava su `conflict`.
- `forStudent` vraća samo zadnju objavu studentu vlasniku rada, `null` prije prve objave; nikad nacrt ni autora.
- Odgovor je zatvoren status, nikad poruka ni SQLSTATE baze. Redak neočekivanog oblika je `unavailable`.
- Nema ocjene ni bodova (ocjena ostaje u Merlinu/Studomatu). Ništa ne dira predaju, dokument, hash lanac ni dnevnik pristupa.
