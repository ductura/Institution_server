# Napomene studenta za nastavnika

`createTeacherSubmissionNotesReader` poziva `app.submission_notes(zadatak, student)` i vraća napomene koje je student zapisao uz predaju, najstarije prve. Pristup provjerava baza prema odnosu čitatelja sa studentovim radom (nastavnik kolegija, nastavnik seminarske grupe, mentor); odbijen pristup i nepostojeći zadatak ili student izgledaju jednako (`not_found`). Čitanje ne piše u dnevnik pristupa. Student se u istoj transakciji nalazi po oznaci iz zahtjeva (`withStudent`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti `not_found` kao nepoznat.

Napomena koja je samoprijava izostavljenog izvora (R-146, `student.source-self-reports.post`) ima i `selfReport.revision`, predanu reviziju na koju se odnosi. Oznake vraća `app.source_self_reports(zadatak, student)` uz istu provjeru odnosa.
