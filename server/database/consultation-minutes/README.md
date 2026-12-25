# server/database/consultation-minutes

Priključak baze za potvrdu zapisa konzultacije od nastavnika i za potvrđeni zapisnik (SRV-PREDANO-8, Ductus#2074; migracija 20261224010000). Svaki poziv je jedna `withActor` transakcija nad jednom funkcijom sheme `collaboration`:

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- `confirm` (`confirm_consultation_record`): nastavnik rada jednom potvrđuje zapis; baza čuva presliku zapisa u tom trenutku. Vraća minutu potvrde i brojeve dopuna i zadataka;
- `listConfirmations` (`list_consultation_teacher_confirmations`): potvrđeni zapisi rada, najstariji sastanak prvi;
- `minutes` (`consultation_minutes`): potvrđena preslika, minuta potvrde i odgovor studenta vlasnika (ili `null`).

Pristup odlučuje baza odnosom prema radu, samo strana nastavnika (C-23): student, tuđi nastavnik, nepoznat rad, zapis drugog rada i još nepotvrđen zapis (za `minutes`) su isti ZD403, koji port vraća kao `not_found`. ZD401 je `unauthenticated`, ZD409 `conflict` (već potvrđeno), ZD422 `invalid_input` (preslika prevelika).

Odgovor je zatvoren status, nikad poruka ni SQLSTATE. Redak ili preslika neočekivanog oblika je `unavailable`. Ništa ne mijenja zapis, dopune, zadatke ni odgovor studenta; u odgovoru nikad nema autora ni imena.

Testovi: `consultation-minutes.test.ts`.

## Što izvozi

`createConsultationMinutes`, `copyOf` i tipove odgovora.

## Što ne smije uvoziti

Ništa osim tipa `WithActor` iz `server/database`.
