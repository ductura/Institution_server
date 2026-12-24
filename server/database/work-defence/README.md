# server/database/work-defence

Priključak baze za obranu uživo (STUDIO-15-SRV, Ductus#2074, paket „Ductura Studio 60”, funkcije 55, 56 i 57). Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (`read_work_defence`, `act_in_work_defence`, migracija `20261223990000`).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- Nastavnik rada otvara krug pitanjem uz tvrdnju (tekstno sidro), postavlja potpitanje ili traži suprotni stav i zaključuje ili prekida krug; student rada odgovara obrazloženjem i točnim rasponom iz rada kao dokazom. Obje strane čitaju iste korake; `own` označava pozivateljeve, nitko nije imenovan i nema vremena.
- Korak druge strane, korak izvan reda ili iz zastarjele kartice je `conflict` i ništa ne mijenja. Tko nema odnos s radom, nepoznat rad i druga ustanova dobivaju isti `not_found` (C-23).
- Odgovor je zatvoren status, nikad poruka ni SQLSTATE baze. Redak neočekivanog oblika je `unavailable`.
- Ništa ne dira dokument, hash lanac ni dnevnik pristupa. Koraci odlaze s radom (`delete_work_defence` i `purge_orphan_work_data`, samo uloga zadržavanja).

ARH-C1: `act` prima neobavezni zadnji argument, id predaje koju je nastavnik vidio (`null`: bez predaje). Druga predaja daje `conflict` i korak se ne upisuje. Pravila su u [shown-submission](../shown-submission/README.md).
