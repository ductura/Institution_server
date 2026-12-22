# server/institution/assignment-current-version

Čitač za obrazac nastavnika u WEB-19. U jednoj naredbi čita aktualnu verziju
zadatka pod RLS-om i provjerava nastavnički odnos prema tom zadatku.
HTTP sloj provjerava odgovor prema ugovoru `institution.assignment.get`.
Integracijski test pristupa koristi PostgreSQL u CI-ju.

Zadatak mentorstva nema kolegij, pa ga ta ruta ne vraća (404). Mentor ga čita
rutom `mentorship.assignment.get`, bez kolegija i grupa. Vrijedi samo dok je
mentorstvo otvoreno, a zamjenski mentor ga čita dok zamjena traje.
