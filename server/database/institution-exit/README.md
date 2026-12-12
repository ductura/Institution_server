# institution-exit

Stanje izlaza ustanove i operaterov čitač svih podataka jedne ustanove (PRAVO-IZVOZ-USTANOVA, plan M10.6-P02; migracija `20261223120000_institution_exit.sql`). Tko smije (operater platforme) i koji retci izlaze odlučuje baza; adapter samo preslikava retke i odbijanja (ZD401, ZD403, ZD404, ZD409, ZD422), a sve ostalo, i redak izvan svoje klase, je `unavailable`. Redak izvora izlazi kao JSON koji je napisala baza, nepromijenjen.
