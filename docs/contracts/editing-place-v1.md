# Mjesto zadnjeg uređivanja v1

**Status: ugovor zadatka ED-POB-10.a** (`Risk: critical`). Poslužitelj čuva gdje je student zadnji put uređivao rad, da na drugom uređaju može nastaviti na istom mjestu. Ugovor je aditivan: dvije nove rute, a nijedna postojeća ruta ni polje se ne mijenja. API 1.654.0. Sučelje („nastavi ovdje”) radi WEB u ED-POB-10.b.

Kod:

- migracija `db/main/migrations/20270102120000_editing_place.sql`, pgTAP `db/main/tests/593-editing-place.sql`;
- ugovor `server/contracts/routes/editing-place.ts`, vektori `server/contracts/vectors/work.editing-place.get.json` i `work.editing-place.put.json`;
- priključak baze `server/database/editing-place/`, HTTP rub `server/http/editing-place/`;
- lažni dev server `packages/test-fakes/dev-server/versions-routes.ts`.

## Rute

| Ruta                                           | Operacija                | Tijelo      | Odgovor 200          |
| ---------------------------------------------- | ------------------------ | ----------- | -------------------- |
| `GET /api/v1/works/{documentId}/editing-place` | `work.editing-place.get` | —           | `{ place, savedAt }` |
| `PUT /api/v1/works/{documentId}/editing-place` | `work.editing-place.put` | `{ place }` | `{ place, savedAt }` |

- `place` je `{ block, offset }` ili `null`. `block` je oznaka bloka (`^[a-zA-Z0-9_-]{1,64}$`), a `offset` broj UTF-16 jedinica od početka bloka, od 0 do 1 000 000.
- `savedAt` je vrijeme poslužitelja (UTC), a `null` kad ništa nije spremljeno.
- `PUT` s `{ "place": null }` zaboravlja mjesto. Vrijedi zadnji upis, s kojeg god uređaja došao.
- Poslužitelj ne provjerava postoji li blok u radu. Ako ga više nema, klijent mjesto zanemaruje. Klijent ne šalje svaki pomak pokazivača, nego mjesto nakon stanke u pisanju i pri odlasku iz rada.
- Odbijanja: bez žive sesije 401; tuđi, nepostojeći i neispravan rad 404 (jedan odgovor, C-23); neispravno tijelo 422; čuvari mutacije i tijela (400, 403, 408, 413, 415) kao na ostalim rutama; neočekivana pogreška 503.

## Tko smije

| Osoba                                            | Čita i sprema |
| ------------------------------------------------ | ------------- |
| student, vlasnik rada                            | samo svoje    |
| trenutačni član tima na zajedničkom dokumentu    | samo svoje    |
| nastavnik zadatka, mentor, drugi student, uprava | ne            |
| tko je izašao iz tima ili kolegija               | ne            |

Pristup se provjerava iz odnosa pri svakom zahtjevu. Mjesto jednog člana tima ne vidi ni drugi član.

## Odnos prema mjestu čitanja

`readingPlace` u [self-note-sealed-v1](self-note-sealed-v1.md) je mjesto do kojeg je vlasnik čitao i vezano je uz poruku samom sebi. Mjesto uređivanja je zaseban zapis, ima ga svaki član tima i nijedno ne mijenja drugo.

## Pohrana i brisanje

- `collaboration.editing_place`: jedan redak po osobi i radu, prisilni RLS s jednom politikom vlasnika sheme. Klijent tablicu ne dira; `ductus_app` smije izvršiti samo `get_editing_place` i `set_editing_place`.
- Ne sadrži tekst rada, povijest mjesta ni podatak o uređaju. Nije dio evidencije, predaje ni izvoza rada i ne mijenja nijedan od tih zapisa.
- Briše se s podacima rada (`collaboration.purge_orphan_work_data`) i čeka iste pravne zastoje.
- Pri izlasku ustanove ne predaje se ustanovi (iznimka s razlogom je u `db/main/tests/345-institution-exit.sql`).

## Poznate granice

- Mjesto nije u studentovu izvozu vlastitih podataka.
- Tko izađe iz tima ili kolegija, svoje mjesto više ne može zaboraviti; ono odlazi s podacima rada.
