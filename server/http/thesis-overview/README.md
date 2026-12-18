# Popis završnih i diplomskih radova fakulteta (HTTP)

`createThesisOverviewRoutesFor` (SRV-V16-POPIS-FAKULTET) poslužuje rutu `GET /api/v1/institution/thesis-overview` iz `server/contracts/routes/thesis-overview.ts`. Pristup odlučuje baza (samo administrator fakulteta); adapter provjerava upit (`stage`, `limit`, `after`, svaki najviše jednom, nijedan drugi) i greške `ZD401`–`ZD422` pretvara u zatvorene riječi ugovora. Odgovor koristi `Cache-Control: no-store`.

Izvješće za dekanat (NF-A-IZVJESCE-DEKANAT-SRV): `GET /api/v1/institution/thesis-overview/report` i `.../report/csv`; adapter prima samo `academicYear`, `ZD404` pretvara u 404, a CSV piše s BOM-om, `;` i CRLF; broj skriven da zaštiti „<5” je u CSV-u `x`. Neispravan upit (422) pokreće samo provjeru uloge (`refuseBadQuery`), ne cijelo izvješće, a CSV prolazi istu provjeru sheme kao JSON. Vidi [docs/contracts/thesis-report-v1.md](../../../docs/contracts/thesis-report-v1.md).

Dodatak SRV-IZVJESCA-USTANOVE-DODATAK (Studio II): `.../report/filtered`, `.../report/filtered/csv` i `.../report/totals/csv` primaju uz `academicYear` i `studyProgramme`; upit se provjerava shemom upita svake rute (stare rute i dalje samo `academicYear`). Filtar po tjednu je kasniji zadatak. Sve rute izvješća čitaju `app.read_thesis_report_filtered`. Izvoz zbrojeva je jedan CSV redak (`thesis-report-totals.csv`).
