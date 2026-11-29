# assignment-milestones

Priključak baze za etape (međurokove) zadatka kolegija. FUN-PLANER-SRV (Ductus#2063), na migraciji `20261221140000_assignment_milestones.sql` (FUN-PLANER-BAZA). Jedan poziv je jedna `withActor` transakcija nad jednim RPC-om: `app.read_assignment_milestones` (popis po redu) i `app.replace_assignment_milestones` (zamjena cijelog popisa). Tko smije odlučuje baza: samo nastavnik kolegija zadatka kolegija (C-23); student, nastavnik drugog kolegija ili ustanove i mentor mentorskog zadatka dobivaju isto što i nepostojeći zadatak.

Odgovor je zatvoren status, nikad poruka baze: `ZD401` je `unauthenticated`, `ZD404` `not_found`, `ZD409` `conflict` (uklonila bi se etapa koju je neki rad predao ili za koju ima stanje), `ZD422` `invalid`, sve ostalo `unavailable`. Redak neočekivanog oblika (pozicija nije 1, 2, 3 …, rok nije trenutak) je `unavailable`. Rok se vraća kao UTC trenutak (`Date.toISOString`).
