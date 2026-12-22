# work-messages

Priključak baze za kratke poruke uz rad (SRV-1106, migracija `20261121140000_work_message.sql`). Jedan poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration`; tko smije (student rada i nastavnici zadatka) odlučuje baza, a razgovor je isti za sve sudionike, redom pisanja. Ne čita i ne piše dokument.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.
