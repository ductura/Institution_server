# Stanje zapisa rada v1

**Status: ugovor zadatka R-203** (`Risk: critical`). Zapis nastanka rada koji se ne može pročitati ne zaustavlja ni predaju ni nastavnikov pregled. Iz takvog zapisa ništa se ne prikazuje, a student i nastavnik doznaju u kojem je stanju. Ugovor je aditivan: jedna nova ruta i jedno novo neobavezno polje.

Kod:

- migracija `db/main/migrations/20270102130000_work_record_state.sql` (samo funkcije, bez nove tablice), pgTAP `db/main/tests/592-work-record-state.sql`;
- ugovor `server/contracts/routes/work-record-state.ts`, vektori `server/contracts/vectors/work.record-state.get.json`;
- priključak baze `server/database/work-record-state/`, HTTP rub `server/http/work-record-state/`.

## Ruta

| Ruta                                          | Operacija               | Odgovor 200           |
| --------------------------------------------- | ----------------------- | --------------------- |
| `GET /api/v1/works/{documentId}/record-state` | `work.record-state.get` | `{ state, affected }` |

| `state`         | Značenje                                                            |
| --------------- | ------------------------------------------------------------------- |
| `not_submitted` | nema važeće predaje, pa zapis još nije provjeren                    |
| `checking`      | rad je predan, a provjera zapisa još traje                          |
| `complete`      | zapis predane verzije pročitan je u cijelosti                       |
| `incomplete`    | za dio vremena zapis nije potvrđen; `affected` kaže od kada do kada |
| `unreadable`    | zapis se ne može pročitati; ništa se iz njega ne prikazuje          |

- `affected` je `{ from, to }` na minutu, samo uz `incomplete`; inače `null`.
- Stanje opisuje zapis, ne studenta. Uzrok nije utvrđen i odgovor ga ne navodi. Predaja, njezino vrijeme i tekst vrijede u svakom stanju.
- `unreadable` ostaje i nakon povlačenja predaje. Ukida ga tek kasnija predaja čiji je zapis uredno pročitan.
- Odbijanja: bez žive sesije 401; bez prava, nepoznat i neispravan rad 404 (jedan odgovor, C-23); nastavnik bez drugog koraka prijave 403; neočekivana pogreška 503.

## Brzi pregled nastavnika

`teacher.fast-path.post` šalje neobavezan popis `unreadable`: radove čiji se zapis ne može pročitati, svaki s tekstom i bez podataka o nastanku. Ti radovi nisu u `students`, a ostali na popisu ostaju potpuni. Kad su svi zapisi pročitani, polja nema.
