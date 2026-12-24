# Prekidač fakulteta za ritam pisanja

Port za administratora ustanove (RITAM-ROK-SRV, dio B, odluka D-338): `list` čita `institution.admin_rhythm_units`, `set` poziva `institution.admin_switch_rhythm_unit` (migracija 20261227496000). Tko smije i što je sastavnica ustanove odlučuje baza.

Odbijanja su ishodi: ZD401 `unauthorized`, ZD403 `forbidden`, ZD422 `invalid_input`. Redak neočekivanog oblika je iznimka.
