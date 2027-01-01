# Pravila s početka zadatka v1

**Status: ugovor zadatka R-155** (`Risk: critical`). Rad se čita po pravilima koja su vrijedila kad je zadatak nastao, a izmjena vrijedi samo za nove zadatke. Ruta vraća te vrijednosti, da ih pregled rada, potvrda i reprodukcija prikažu jednako. Ugovor je aditivan: jedna nova ruta, a nijedna postojeća ruta ni polje se ne mijenja.

Kod:

- migracija `db/main/migrations/20261231230000_work_rules_at_start.sql` (samo funkcija za čitanje, bez nove tablice), pgTAP `db/main/tests/575-work-rules-at-start.sql`;
- ugovor `server/contracts/routes/work-rules-at-start.ts`, vektori `server/contracts/vectors/work.rules-at-start.get.json`;
- priključak baze `server/database/work-rules-at-start/`, HTTP rub `server/http/work-rules-at-start/`;
- lažni dev server `packages/test-fakes/dev-server/versions-routes.ts` (pravila fakulteta ne veže uz zadatak, pa je `rulesVersion` ondje uvijek `null`).

## Ruta

| Ruta                                            | Operacija                 | Odgovor 200                                     |
| ----------------------------------------------- | ------------------------- | ----------------------------------------------- |
| `GET /api/v1/works/{documentId}/rules-at-start` | `work.rules-at-start.get` | `{ documentId, rulesVersion, evidenceProfile }` |

- `documentId` je oznaka pod kojom pozivatelj poznaje rad; pri anonimnom ocjenjivanju to je oznaka rada, ne pravi ID.
- `rulesVersion` je verzija pravila fakulteta za tu vrstu rada, isti broj kao `versionNo` u `student.faculty-rules.get`. `null` znači da fakultet tada nije imao pravila za tu vrstu rada. To nije `rulesVersion` konfiguracije ustanove iz početka rada.
- `evidenceProfile` je `basic` ili `extended`, uvijek stvarna vrijednost.
- Odbijanja: bez žive sesije 401; bez prava, nepoznat i neispravan rad 404 (jedan odgovor, C-23); nastavnik bez drugog koraka prijave 403; neočekivana pogreška 503.

## Odakle su vrijednosti

Obje su iz prve verzije zadatka (`institution.assignment_version`, `version_no = 1`), koja se nakon upisa ne može promijeniti. Nova verzija zadatka, druga vrsta rada ili nova pravila fakulteta ne mijenjaju odgovor za postojeći rad. Novi zadatak dobiva pravila koja vrijede kad nastane.

## Tko što vidi

| Osoba                                                                                           | Odgovor |
| ----------------------------------------------------------------------------------------------- | ------- |
| student, vlasnik rada                                                                           | da      |
| nastavnik zadatka, mentor                                                                       | da      |
| ostali članovi tima, drugi studenti, nastavnici drugih kolegija, administrator i druga ustanova | 404     |

Odgovor nema teksta rada ni osobnih podataka, pa se čitanje ne bilježi u dnevnik pristupa.
