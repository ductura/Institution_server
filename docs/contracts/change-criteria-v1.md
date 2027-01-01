# Promjena vezana na kriterij v1

**Status: ugovor zadatka OC-60.** Nastavnik pri usporedbi dviju verzija rada veže promijenjeni blok na jedan kriterij rubrike zadatka. Sučelje po tim vezama grupira usporedbu, a promjene bez veze pokazuje pod „bez kriterija”. Alat kriterij ne predlaže i ne pripisuje ga sam. Ugovor je aditivan: dvije nove rute, a nijedna postojeća ruta ni polje se ne mijenja.

Kod:

- migracija `db/main/migrations/20270101060000_change_criteria.sql`, pgTAP `db/main/tests/581-change-criteria.sql`;
- ugovor `server/contracts/routes/change-criteria.ts`, vektori `server/contracts/vectors/teacher.change-criteria.get.json` i `teacher.change-criterion.put.json`;
- priključak baze `server/database/change-criteria/`, HTTP rub `server/http/change-criteria/`;
- lažni dev server `packages/test-fakes/dev-server/change-criteria-routes.ts`.

## Rute

Obje su na `/api/v1/teacher/works/{documentId}/change-criteria`.

| Metoda | Operacija                      | Ulaz                                                        | Odgovor 200                                                         |
| ------ | ------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------- |
| `GET`  | `teacher.change-criteria.get`  | upit `?fromRevision=&toRevision=`                           | `{ documentId, fromRevision, toRevision, rubricVersion, links }`    |
| `PUT`  | `teacher.change-criterion.put` | tijelo `{ fromRevision, toRevision, blockId, criterionId }` | `{ fromRevision, toRevision, rubricVersion, blockId, criterionId }` |

- `links` je popis `{ blockId, criterionId }`, poredan po `blockId`, najviše 1000 za jedan par verzija. Blok bez veze nije na popisu.
- Blok u jednom paru verzija ima najviše jedan kriterij. Novi upis zamjenjuje stari, a `criterionId: null` vezu uklanja, i kad je nema. Ponovljen isti zahtjev daje isti ishod.
- Veza vrijedi za točno taj par verzija; drugi par ima svoje veze.
- `rubricVersion` je važeća verzija rubrike, a 0 znači šest zadanih kriterija dok nastavnik rubriku nije postavio. Kad nastavnik objavi novu verziju rubrike, veze uz staru više se ne prikazuju.
- `fromRevision` mora biti manji od `toRevision`. Obje verzije moraju biti na popisu verzija koji nastavnik vidi uz rad; ne moraju biti predane.
- Poslužitelj ne provjerava postoji li `blockId` u tim verzijama. Vezu na blok kojeg u usporedbi nema sučelje izostavlja.
- Dok se zadatak ocjenjuje anonimno, `documentId` je oznaka rada, u zahtjevu i u odgovoru.
- Odbijanja: bez žive sesije 401; tuđi, nepostojeći i neispravan rad, verzija koju nastavnik ne vidi i kriterij izvan važeće rubrike 404 (jedan odgovor, C-23); pogrešan redoslijed verzija, neispravan upit ili tijelo i veza iznad granice 422; čuvari mutacije i tijela (400, 403, 408, 413, 415) kao na ostalim rutama; neočekivana pogreška 503.

## Tko smije

| Osoba                                          | Čita       | Upisuje i uklanja |
| ---------------------------------------------- | ---------- | ----------------- |
| nastavnik zadatka                              | samo svoje | samo svoje        |
| student i član tima                            | ne         | ne                |
| mentor, drugi nastavnik, drugi student, uprava | ne         | ne                |

Pristup se provjerava iz odnosa pri svakom zahtjevu. Autor dolazi iz sesije, nikad iz tijela. Dva nastavnika istog zadatka ne vide veze jedan drugome.

## Što veza nije

Veza je nastavnikov radni zapis. Nije ocjena, napomena studentu ni dio evidencije: ne ulazi u rad, predaju, sažetke ni izvoz rada i iz nje se ništa ne zbraja. Nema studentske rute.

## Pohrana, brisanje i izvoz

- `collaboration.work_change_criterion`: redak po autoru, paru verzija, verziji rubrike i bloku, prisilni RLS s jednom politikom vlasnika sheme. Klijent tablicu ne dira; `ductus_app` smije izvršiti samo `list_change_criteria` i `save_change_criterion`.
- Briše se s podacima rada (`collaboration.purge_orphan_work_data`) i čeka iste pravne zastoje.
- Pri izlasku ustanove predaje se ustanovi (`app.institution_exit_sources`), kao i ostali nastavnikovi zapisi uz rubriku.
