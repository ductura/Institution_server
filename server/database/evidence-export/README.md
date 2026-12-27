# server/database/evidence-export

Izvor izvoza evidencije jednog rada (NF-S-EVID-IZVOZ-SRV, PRODUCT §6 Student 11), samo za studenta čiji je rad.

## Što radi

U jednoj transakciji pod `withActor` čita tablice koje web uloga već čita pod RLS-om (`evidence.package`, `evidence.segment`, `evidence.receipt`, politike iz `20261126100600_rls_initplan.sql`): sesija vidi samo retke svoje ustanove i svoje osobe. Zato tuđi rad, nastavnikov zahtjev za studentov rad i nepoznat dokument ne nalaze paket i daju isti `not_found` (C-23). Nema nove funkcije baze ni novog prava.

- sesija bez osobe (`app.current_user_id()` je null): `unauthenticated`;
- prvi paket dokumenta, kao u ruti otvaranja rada (`open-work.ts`);
- odsječci redom lanca (`sequence_from`), svaki s prvom potpisanom potvrdom v2; odsječak čija je potvrda još na čekanju nema je, a izvoz završava prije njega (zadnja potvrđena revizija);
- ključevi potvrda domene rada, istim čitanjem kao ruta otvaranja (`receiptKeys`).

Ne piše ništa. Svaki redak se provjerava prije izlaska iz mape (oblik potvrde, JCS, omotnica potpisa, veza na odsječak, paket, domenu i dokument); potpis i lanac provjerava graditelj u `server/evidence/evidence-export`.

`submitted-under.ts` (R-73) čita pod kojom je verzijom aplikacije i kojim pravilima zaprimljena svaka predaja rada, i povučena: zadatak nalazi iz paketa pod istim RLS-om, a ostalo daju postojeći čitači studenta zadatka (`app.my_submission_citation_styles`, `app.my_submission_print_versions`, `app.my_submission_builds`, `app.my_submitted_rules`). Izdanje i profil pravila oblikovanja baza daje samo za predaju koja vrijedi. Tko više nije student zadatka, dobiva `not_listed`, nikad prazan popis.

## Tko ga zove

`server/http/portable-record` (ruta `student.evidence-export.get`) s tokenom sesije iz kolačića.

## Koje podatke dira

Samo čita `evidence.package`, `evidence.segment`, `evidence.receipt` i `evidence.signing_key`; `submitted-under.ts` i `evidence.project` te zapise predaja kroz navedene čitače.
