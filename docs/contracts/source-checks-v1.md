# Zapis provjere izvora v1

**Status: ugovor zadatka R-8** (`Risk: critical`). Kad se spremljeni izvor provjeri u javnim katalozima, ishod se sprema s vremenom, pa reprodukcija i pregled rada mogu kasnije pokazati što je katalog tada odgovorio. Ugovor je aditivan: dvije nove rute. Postojeće provjere (`student.work-sources.check.post` i `student.work-sources.existence.post`) i dalje ništa ne spremaju.

Kod:

- migracija `db/main/migrations/20270101010000_source_check.sql`, pgTAP `db/main/tests/577-source-check.sql`;
- ugovor `server/contracts/routes/source-checks.ts`, vektori `server/contracts/vectors/work.source-checks.post.json` i `work.source-checks.get.json`;
- priključak baze `server/database/source-checks/`, HTTP rub `server/http/source-checks/`, upit iz spremljenog izvora `server/source-lookup/stored-source-reference.ts`;
- lažni dev server `packages/test-fakes/dev-server/source-check-routes.ts` (ne pita kataloge: izvor s DOI-jem je `found`, ostali su `weak`).

## Rute

| Ruta                                                        | Operacija                 | Odgovor                                              |
| ----------------------------------------------------------- | ------------------------- | ---------------------------------------------------- |
| `POST /api/v1/works/{documentId}/sources/{sourceId}/checks` | `work.source-checks.post` | 201 `{ sourceId, checkedAt, outcome, retraction }`   |
| `GET /api/v1/works/{documentId}/source-checks`              | `work.source-checks.get`  | 200 `{ documentId, checks }`, od najstarije provjere |

- `POST` nema tijela. Poslužitelj čita spremljeni izvor, pita kataloge i sam određuje ishod; klijent ga ne može poslati.
- `checkedAt` je vrijeme provjere, ne vrijeme dodavanja izvora. Vrijeme dodavanja i korak u kojem je navod dodan dolaze iz zapisa rada.
- Izvor bez zapisa provjere znači samo da provjera nije zabilježena, ne da izvora nema. Stari navodi nemaju zapisa.

## Ishodi

Ishod je odgovor kataloga u tom trenutku, ne ocjena izvora ni rada.

| `outcome`     | Značenje                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------- |
| `found`       | katalog ima zapis s tim DOI-jem ili zapis koji se podudara s izvorom                                |
| `weak`        | katalog ima samo sličan zapis                                                                       |
| `not_found`   | katalog nema takav zapis                                                                            |
| `not_indexed` | izvor je hrvatski i nema zapisa; katalozi su za takvu građu nepotpuni, pa izostanak ništa ne govori |
| `unavailable` | katalog nije odgovorio na vrijeme                                                                   |

`retraction` postoji samo uz `found`: `retracted` (povučen), `partial` (djelomično povučen), `concern` (izražena zabrinutost) ili `null`.

## Odbijanja

Nijedno odbijanje ništa ne sprema.

- 401 bez žive sesije.
- 404 bez prava, za nepoznat ili neispravan rad i za izvor koji nije u popisu tog rada (jedan odgovor, C-23). Provjerava se prije vanjskog upita.
- 422 kad se izvor ne može provjeriti (mrežni izvor bez DOI-ja ili zapis bez naslova i DOI-ja) i kad je zapis pun: 50 provjera po izvoru i 2000 po radu.
- 403 i 503 kad vanjski upiti nisu dopušteni (niže), te 503 za neočekivanu pogrešku.
- 429 s `Retry-After` kad je poziv prebrz.
- `GET`: nastavnik bez drugog koraka prijave dobiva 403.

## Što odlazi izvan poslužitelja

U Crossref i OpenAlex idu samo DOI, naslov, autori, godina te časopis ili knjiga izvora. Tekst rada, ID rada, student, izdavač, adresa i ISBN ne odlaze. Vrata su ista kao kod ostalih upita u kataloge (D-201, D-232): lokalni lažni OIDC, `demo-fakultet`, student, dok DPIA ne kaže drugačije.

## Što se sprema

Tablica `institution.source_check` samo se dopunjuje: ID izvora, ishod, povlačenje i vrijeme, uz ustanovu, zadatak i studenta. Naslov i drugi tekst izvora se ne spremaju. Provjere ostaju i kad student ukloni izvor iz popisa. Student može promijeniti izvor nakon provjere, ili između čitanja izvora i upisa ishoda; zapis tada i dalje govori o izvoru kakav je bio kad je poslan upit.

## Tko što vidi

| Osoba                                                                                           | Provjerava | Čita |
| ----------------------------------------------------------------------------------------------- | ---------- | ---- |
| student, vlasnik rada                                                                           | da         | da   |
| nastavnik zadatka, mentor                                                                       | ne         | da   |
| ostali članovi tima, drugi studenti, nastavnici drugih kolegija, administrator i druga ustanova | ne         | ne   |

Odgovor nema teksta rada, pa se nastavnikovo čitanje ne bilježi u dnevnik pristupa.
