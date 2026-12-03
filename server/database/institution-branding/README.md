# server/database/institution-branding

Port baze prikaznog znaka ustanove (SRV-USTANOVA-ZNAK, migracija `20261221440000_institution_branding.sql`).

- `read(token)`: redak ustanove iz sesije bez bajtova (`app.my_institution_branding`) ili `null`.
- `logo(token, sha256)`: bajtovi i tip samo pod trenutačnim hashom vlastite ustanove (`app.my_institution_logo`); sve drugo je `not_found`, a neispravan hash ne ide u bazu.
- `writer(token)`: smije li sesija pisati (živa sesija i potvrđena uloga administratora, `institution.actor_has_role`); rukovatelj ga pita prije čitanja logotipa. `put` provjerava ponovno.
- `put(token, write)`: potvrđeni administrator ustanove zamjenjuje redak (`app.put_institution_branding`), pa ga čita u istoj transakciji.

ZD401, ZD403 i ZD422 su ishodi; sve drugo i redak izvan oblika bacaju.
