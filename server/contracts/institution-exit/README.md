# server/contracts/institution-exit

Ugovor izlaza iz usluge (SRV-1810, plan M10.6-P01, D-274 MQ12, F-04): paket sa svim podacima fakulteta i njegov manifest. Odluke su u [ADR-u](../../../docs/adr/institution-exit.md) (ODOBREN 12. 12. 2026.). Ovdje je samo ugovor; stanje izlaza, čitač i posao (P02) su u migraciji `20261223120000_institution_exit.sql` i u `server/http/institution-exit`, a predaja (P03) je zaseban korak.

- `package.ts`: TypeBox sheme i tipovi: zahtjev ustanove (`InstitutionExitRequestV1`), manifest `ductura-institution-exit-v1` (`InstitutionExitManifestV1`), zapis predaje (`InstitutionExitHandoverV1`), stanja, popis onoga što izlaz nikad ne radi.
- `check.ts`: `checkInstitutionExitManifestV1`, čitanje manifesta: zatvoren oblik, datoteke poredane i bez duplikata, svih 30 klasa podataka prisutno. Odbijanje nosi samo kod.

Pokreće ga samo operater. Izlaz ne briše ništa (`deletesNothing: true`, `deletion: "none"`). Nema rute za korisnike; jedine su tri operaterske rute pod `/api/v1/ops`. Uvozi samo `@sinclair/typebox`.
