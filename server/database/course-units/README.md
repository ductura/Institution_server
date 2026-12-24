# Fakultet kolegija

Port za administratora ustanove (FAK-15-SRV): `list` čita `institution.admin_units` i `institution.admin_course_units` (migracija 20261227494000), `set` poziva `institution.admin_set_course_unit` (migracija 20261227493000). Tko smije, što je sastavnica ustanove i do kada se ispravlja odlučuje baza.

Odbijanja su ishodi: ZD401 `unauthorized`, ZD403 `forbidden`, ZD404 `not_found`, ZD409 `conflict`, ZD422 `invalid_input`. Redak neočekivanog oblika je iznimka.
