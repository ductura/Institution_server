# Čitanje zapisa za operatora

Jedan poziv `public.operator_log(from, to, after)` baze zapisa (migracija S-1K.5-a, DAN-835-1; pgTAP `db/logs/tests/040-operator-log.sql`). Funkcija je `SECURITY DEFINER`, pravo izvršavanja ima samo `ductus_logs_reader`, vraća najviše 1000 redaka poredanih po `seq` i maskira adrese na mrežu /24 ili /48. Zato čitač ide kroz vlastiti bazen `logsReader` (`LOGS_READER_DATABASE_URL`), nikad kroz `logs`, čija prijava je pisač (DAN-843-2).

Čitač ne vjeruje retku samo zato što je došao iz funkcije. Cijelu stranicu odbija kad je redaka više od 1000, kad `seq` nije cijeli broj veći od `after` i od prethodnog retka, kad `at` nije u prozoru ili kad je neka vrijednost u `fields` cijela IP adresa. Ostali oblik (vrsta zapisa, imena polja) provjerava ruta shemom ugovora.

`operator-actions.ts` (NF-O-DNEVNIK-SRV, migracija `20261223120000_operator_action_log.sql`) je zaseban adapter glavne baze: dnevnik radnji operatera preko svih ustanova (`audit.operator_action_log`, samo dodavanje). Tko je operater i koje retke čita administrator (samo svoje ustanove iz sesije) odlučuje baza; adapter provjerava ulaz prije poziva, greške baze postaju odbijanja, a red izvan oblika ili tuđe ustanove je „unavailable”. Rute su u `server/http/operator-actions/`.
