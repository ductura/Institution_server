# Zapisi konzultacija

Port zajedničkog zapisa konzultacije o jednom radu i njegovih dopuna (SRV-1105, Ductus#2051; N-12, D-47, PO-22).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

## Što radi

`createConsultationRecords(withActor)` daje `list`, `create` i `addAddition`, svaki u jednoj transakciji nad funkcijom `collaboration.list_consultation_records`, `create_consultation_record_v2` (od F4 vala 2 #2 s vremenom održavanja `held_at`, cijela minuta; stara funkcija ostaje) ili `add_consultation_addition`:

- pristup odlučuje baza odnosom komentara: nastavnik zadatka ili student vlasnik rada; tuđi, nepoznati i neispravan rad su isti ZD403, koji port vraća kao `not_found` (C-23);
- revizija zapisa mora biti revizija istog rada (inače ZD422, `invalid_input`); prazna tema i prazna ili prazna-po-znakovima dopuna također;
- zapis i dopuna se samo dodaju, nikad mijenjaju ni brišu; vrijeme dopune je cijela UTC minuta (D-24);
- ishodi su vrijednosti (`ok`, `unauthenticated`, `not_found`, `invalid_input`, `unavailable`); sve drugo se baca.

Uz `requestKey` (ARH-S9b) zovu se `create_consultation_record_with_key` i `add_consultation_addition_with_key` (migracija `20261227391000`), po obrascu iz [server/database/README.md](../README.md), „Ključ zahtjeva”. Ponovljen zahtjev ne upisuje ništa, a odgovor nosi zapis ili dopunu prvog poziva; odnos prema radu provjerava se i tada.

Testovi: `consultation-records.test.ts`.

## Koje podatke dira

Samo gore navedene funkcije glavne baze; korisnik i ustanova dolaze iz sesije.

## Što izvozi

`createConsultationRecords`, `isCalendarDate`, `recordsOf` i tipove odgovora.

## Što ne smije uvoziti

Ništa osim tipa `WithActor` iz `server/database`.
