# HTTP za zbirna izvješća ustanove

`GET /api/v1/institution/reports/export?report=…&format=csv` (SRV-IZVJESCA-USTANOVE-CSV, vlasnik 12. i 13. 12. 2026.) daje potvrđenom administratoru vlastite ustanove jedno zbirno izvješće kao CSV: `activity` (po tjednu i studijskom programu), `totals` (ukupni zbrojevi) ili `mentor-workload` (opterećenje mentora po programu mentoriranih studenata). Neobavezni filtri: `week` (ISO tjedan `YYYY-Www` koji je završio; ne uz `mentor-workload`) i `programme`. Grupa manja od pet studenata ne izlazi, broj od 1 do 4 je prazna ćelija, ostali su zaokruženi nadolje na višekratnik od pet. Svaki izvoz baza bilježi prije slanja datoteke.

Bez kolačića sesije 401, s tuđim podrijetlom 403, račun koji nije administrator 403 (odlučuje baza), ponovljen, nepoznat ili neispravan parametar 422 (ništa se ne bilježi), odgovor koji nije cijel 503. Datoteka nosi `Cache-Control: private, no-store`. Opis podataka: `docs/contracts/institution-reports-csv-v1.md`.
