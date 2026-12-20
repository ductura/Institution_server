# Rubrika zadatka (SRV-V17-RUBRIC-DEF)

`createAssignmentRubric(withActor)` je port baze za rubriku zadatka: 1 do 12 kriterija `{id, title, levels}`, svaki s točno tri razine `{label, descriptor}` od najniže do najviše, bez broja, težine, zbroja ili ocjene.

- Verzionirano samo dodavanjem (`institution.assignment_rubric_version`, svaka uloga: izmjena i brisanje su `ZD409`). Nastavnik zadatka zamjenjuje rubriku novom verzijom uz `expectedVersion` (`app.publish_assignment_rubric`); druga verzija u međuvremenu je `ZD409`.
- Čita je nastavnik zadatka (`read_assignment_rubric_teacher`: verzija 0 i prazan popis dok je nema) i student zadatka (`read_assignment_rubric_student`: dok je nema, port vraća zadanih šest radnih kriterija, verzija 0, s ključevima poruka `workingCriteria.<id>` i `assignmentRubric.level*` umjesto rečenica).
- Pristup iz odnosa (C-23): otvoreni član predmeta s ulogom nastavnika (potvrđena, neopozvana) ili mentor otvorenog mentorstva; student je otvoreni član predmeta ili student otvorenog mentorstva. Tuđi, nepoznat i iz druge ustanove: isti `ZD404`.
- Odvojeno od privatnih radnih kriterija mentora (SRV-1107), koje student ne čita.

PgTAP: `db/main/tests/250-assignment-rubric.sql` i redci u `030-institution-access-matrix.sql`.

Statistika i izmjena nakon ocjenjivanja (RUBRIKA-STATISTIKA-SRV, migracija 20261226000000): `stats` čita `app.assignment_rubric_stats` (po kriteriju zadnje verzije koliko je radova pozivatelj označio na najnižoj, srednjoj i najvišoj razini; samo brojevi, samo vlastite oznake, bez prosjeka, zbroja, ranga, studenta i rada). `changes` čita `app.list_assignment_rubric_changes` (zapis izmjena: dodani, uklonjeni i preformulirani kriteriji po id-u; brojevi prenesenih i izostavljenih oznaka samo nastavniku). `app.publish_assignment_rubric` sada u istoj transakciji prenosi oznake kriterija koji ostaju na novu verziju, upisuje izmjenu (`institution.assignment_rubric_change`, samo dodavanje) i obavještava studente čiji rad ima objavljenu procjenu (vrsta `rubric_changed`, lista `notifications.rubric-changes.list.get`). Oznake uklonjenog kriterija ostaju na staroj verziji. Objavljene procjene se ne mijenjaju.
