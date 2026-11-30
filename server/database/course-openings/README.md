# Kolegij koji otvara nastavnik

Port poziva `institution.teacher_open_course`, `institution.admin_teacher_courses` i `institution.admin_resolve_teacher_course` preko `withActor` (NAS-KOLEGIJ-SRV, Ductus#2063, migracija 20261221280000). Nastavnik otvara kolegij u svojoj ustanovi samo kao sporednu opciju; postojeći kolegij istog imena i akademske godine nudi se umjesto drugog. Administrator ustanove vidi otvorene kolegije i preuzima ih ili spaja s postojećim.

Odbijanja su ishodi, ne iznimke: ZD401 `unauthorized`, ZD403 `forbidden`, ZD404 `not_found`, ZD409 `conflict`, ZD422 `invalid_input`. Svaki poziv je jedna transakcija, a odgovor se provjerava unutar nje, pa odgovor krivog oblika poništava upis.
