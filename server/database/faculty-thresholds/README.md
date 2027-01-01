# faculty-thresholds (baza)

Port baze za pragove fakulteta po vrsti podrijetla (SRV-1111, 20261213100400): jedan RPC po
operaciji kroz `withActor`; odbijanja su ishodi, ne iznimke. Vraća samo pragove i tri riječi
usporedbe, nikad udio.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

Od R-155 (20261229270000, API 1.514.0) predani rad trajno zadržava pragove koji su vrijedili u trenutku predaje. `app.work_origin_comparison` u svakom retku kaže po kojim se pravilima uspoređuje: `current`, `submission` ili `unknown`. Kad pravila u trenutku predaje nisu poznata, ne uspoređuje se ništa. Redak bez vrste znači da nema usporedbe.

Od R-122 (20261231200000) port čita i sprema popis vrsta koje kolegij uspoređuje (`app.course_origin_kinds_read`, `app.course_origin_kinds_put`). `null` i prazan popis nisu isto. Usporedba iz baze dolazi već sužena.
