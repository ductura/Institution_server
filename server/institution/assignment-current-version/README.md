# server/institution/assignment-current-version

Čitač za obrazac nastavnika u WEB-19. U jednoj naredbi čita aktualnu verziju
zadatka pod RLS-om i provjerava nastavnički odnos prema tom zadatku: nastavnik
kolegija ili, za zadatak mentorstva, njegov mentor. Zadatak mentorstva nema
kolegij, pa je `courseId` `null` i grupe se ne čitaju.
HTTP sloj provjerava odgovor prema ugovoru `institution.assignment.get`.
Integracijski test pristupa koristi PostgreSQL u CI-ju.
