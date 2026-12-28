# Mjesta komentara i izjava u reprodukciji v1

**Status: ugovor zadatka R-13-SRV** (`Risk: critical`). Reprodukcija među ključnim trenucima pokazuje i komentare i izjave. Ova ruta za svaki kaže uz koju reviziju stoji. Ugovor je aditivan: jedna nova ruta, a nijedna postojeća ruta ni polje se ne mijenja. API 1.506.0.

Kod:

- migracija `db/main/migrations/20261229170000_replay_moments.sql` (samo tri funkcije za čitanje, bez nove tablice), pgTAP `db/main/tests/540-replay-moments.sql`, a za tim `502-team-document-reads.sql`;
- ugovor `server/contracts/routes/replay-moments.ts`, vektori `server/contracts/vectors/work.replay-moments.get.json`;
- priključak baze `server/database/replay-moments/`, HTTP rub `server/http/replay-moments/`;
- lažni dev server `packages/test-fakes/dev-server/versions-routes.ts` (izjave ne čuva, pa je taj popis ondje uvijek prazan).

## Ruta

| Ruta                                            | Operacija                 | Odgovor 200                  |
| ----------------------------------------------- | ------------------------- | ---------------------------- |
| `GET /api/v1/works/{documentId}/replay-moments` | `work.replay-moments.get` | `{ comments, declarations }` |

- `comments` je popis `{ threadId, commentId, revision }`: svaki objavljeni komentar i svaki odgovor zasebno, istim redom kao na popisu komentara. Nacrta i obrisanih nema. Tekst, autor i vrijeme čitaju se s popisa komentara po `commentId`.
- `declarations` je popis `{ attempt, revision }` po pokušaju: predaje koje su nosile potvrđenu izjavu. Nacrt izjave i predaja koja nije zabilježena nisu na popisu. ID-a predaje nema; `attempt` i `revision` isti su kao u povijesti predaja.
- Popisi su prazni ako nema ničega. Ruta je zasebna jer čitač na webu odbija nepoznato polje u odgovoru `evidence.replay.post`.
- Odbijanja: bez žive sesije 401; bez prava, nepoznat i neispravan rad 404 (jedan odgovor, C-23); nastavnik bez drugog koraka prijave 403; neočekivana pogreška 503.

## Kako se određuje mjesto komentara

Revizija komentara je kasnija od ovih dviju: revizije na kojoj je nit napisana i zadnje revizije spremljene do početka petominutnog prozora komentara.

- Popis komentara pokazuje samo petominutni prozor, pa ni ovdje točno vrijeme ne izlazi: komentar može stajati uz nešto raniju reviziju, nikad uz kasniju od stvarne.
- Kad je rad predan, mjesto nije iza predane revizije, jer ondje završava i reprodukcija.
- `0` znači prije prve spremljene revizije.

## Tko što vidi

| Osoba                                       | Komentari | Izjave              |
| ------------------------------------------- | --------- | ------------------- |
| student, vlasnik rada                       | da        | sve predaje s njom  |
| drugi trenutačni član tima                  | da        | ne                  |
| nastavnik zadatka, mentor                   | da        | samo važeće predaje |
| nastavnik seminarske grupe                  | da        | ne                  |
| svi ostali, bivši član tima, druga ustanova | 404       | 404                 |

Prava su ista kao danas: komentare vidi tko vidi popis komentara, a izjavu nastavnik samo dok je predaja važeća (nije povučena ni vraćena), kao u `app.teacher_declaration`. Zato nastavnik ovdje ne saznaje da je povučena ili vraćena predaja imala izjavu. Privatne bilješke nastavnika ne ulaze ni za koga.

Pri anonimnom ocjenjivanju ruta prima i oznaku rada, a u odgovoru nema ID-a rada, studenta ni predaje. Nastavnikovo čitanje bilježi se u dnevnik pristupa kao reprodukcija (`replay`).
