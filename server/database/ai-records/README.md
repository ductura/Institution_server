# Zapis fakulteta o umjetnoj inteligenciji

Port za administratora ustanove (FAK-10-SRV, dio 2a, odluke D-340 i D-341): `list` čita `institution.admin_faculty_ai_records`, `publish` objavljuje novu verziju kroz `institution.admin_publish_faculty_ai_record`, a `check` bilježi da je izvor ponovno uspoređen (`institution.admin_check_faculty_ai_record`). Funkcije su iz migracije 20261227550000. Tko smije, što je sastavnica ustanove i što je ispravan zapis odlučuje baza.

Odbijanja su ishodi: ZD401 `unauthorized`, ZD403 `forbidden`, ZD409 `conflict`, ZD422 `invalid_input`. Redak neočekivanog oblika je iznimka.
