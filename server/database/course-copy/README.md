# Kopiranje zadataka kolegija

Port poziva `institution.copy_course_assignments` preko `withActor` (FUN-KOPIJA-SRV, migracija FUN-KOPIJA-BAZA). Nastavnik dvaju kolegija kopira sve zadatke izvornog kolegija koji nisu mentorski u ciljni kolegij, s rubrikom i međurokovima, a oba datuma pomiče za `shiftDays` kalendarskih dana. Odgovor su parovi (izvor, kopija) redom roka, naslova i id-a.

Ulaz se provjerava prije baze. Odbijanja su ishodi, ne iznimke: ZD401 `unauthorized`, ZD403 `not_found` (isti odgovor za svako odbijanje, C-23), ZD409 `conflict`, ZD422 `invalid_input`. Cijeli poziv je jedna transakcija, pa odbijanje ništa ne upisuje.
