# Ručna točka verzije v1

**Status: ugovor zadatka SRV-ED-VERZIJA-TOCKA** (`srv-ed-verzija-tocka`, `Risk: critical`). Izvor je nalog na Ductus#2063: serverski dio za ED-CIJELI, stavka 15 (B74, „Spremi točku”) iz `docs/nalazi/paritet-editor-3.md` (WEB grana `ed/cijeli-editor`) i iz lab BLOK-a c.7345805273. Ugovor je aditivan: nova ruta i jedno novo neobavezno polje; nijedna postojeća ruta, polje ni funkcija se ne mijenja. API 1.222.0.

Kod:

- migracija `db/main/migrations/20261221430000_verzija_tocka.sql`;
- pgTAP `db/main/tests/312-revision-point.sql`, redci u `002-matrix-coverage.sql`, `030-institution-access-matrix.sql` i `032-institution-assignments.sql`;
- ruta `server/contracts/routes/versions.ts` (`work.checkpoints.post`, polje `name` u `work.versions.get`), vektori `server/contracts/vectors/work.checkpoints.post.json`;
- priključak baze `server/database/revision-point/` i čitač popisa `server/database/work-versions/`, HTTP rub `server/http/revision-point/`, montiran u `server/server.ts`;
- lažni dev server `packages/test-fakes/dev-server/versions-routes.ts`.

## Rute

| Ruta                                          | Operacija                  | Tijelo                  | Odgovor |
| --------------------------------------------- | -------------------------- | ----------------------- | ------- |
| `POST /api/v1/works/{documentId}/checkpoints` | `work.checkpoints.post`    | `{ name, requestKey? }` | 200     |
| `GET /api/v1/works/{documentId}/versions`     | `work.versions.get`        | —                       | 200     |
| `GET /api/v1/works/{documentId}/versions-v2`  | `work.versions-second.get` | —                       | 200     |

`work.checkpoints.post`:

- Imenuje reviziju na kojoj je rad sada. Klijent šalje samo naziv; reviziju uzima poslužitelj (`evidence.document.current_revision`, red zaključan `FOR SHARE`), nikad iz klijenta, kao `work.restore.post`.
- Tijelo je `{ name, requestKey? }`, a naziv ima 1 do 80 kodnih točaka u obliku NFC, bez kontrolnih znakova (C0, DEL, C1), bez bidi kontrola i izolata (U+202A–U+202E, U+2066–U+2069) i bez razmaka na rubovima, uključujući Unicode razmake (NBSP, U+2000–U+200A, U+3000 i ostale koje skida JavaScript `trim`); tijelo najviše 1024 B. Isto pravilo, znak za znak, provjeravaju ugovor (osim NFC-a, koji uzorak ne može izraziti), `isPointName`, CHECK tablice i `app.record_revision_point`, kao kod `work_plan`. Čitač popisa verzija odbacuje redak koji pravilo ne prima, pa ga tablica nikad ne prima.
- Odgovori 200:
  - `{ outcome: "saved", revision }`: naziv je spremljen uz tu reviziju;
  - `{ outcome: "already_saved", revision }`: revizija već ima naziv i prvi ostaje (ponovni pokušaj bez ključa nakon izgubljenog odgovora ne piše dvaput dok rad ostaje na istoj reviziji);
  - `{ outcome: "no_saved_revision" }`: rad još nema spremljene revizije, ništa se ne zapisuje.
- `requestKey` (ARH-S9b, neobavezan UUID): isti ključ s istim nazivom vraća prvi odgovor, s revizijom koju je tada imenovao, i kad je rad u međuvremenu dobio novu reviziju, pa kasno ponavljanje ne imenuje još jednu. Isti ključ s drugim nazivom je 422. Odgovor `no_saved_revision` ključ ne troši. Čuva se 24 sata, samo za taj račun i ovu radnju (`app.record_revision_point_with_key`, migracija `20261227399600`, pgTAP `491`).
- Odbijanja: bez žive sesije 401; tuđi, nepostojeći i neispravan rad 404 (jedan odgovor za svako odbijanje, C-23); tijelo koje nije točno to 422; čuvari mutacije i tijela (400, 403, 408, 413, 415) kao na ostalim rutama; neočekivana pogreška 503.
- Imenuje samo student vlasnik rada. Nastavnik i svi ostali dobivaju 404.

`work.versions.get`:

- Točka (`Checkpoint`) dobiva neobavezno polje `name` istog oblika. Pristup je isti kao za popis: vlasnik ili nastavnik zadatka, s istim rezom na predanoj reviziji. Nastavnikov red u dnevniku pristupa i dalje piše `app.read_work_versions`, jednom po čitanju.

`work.versions-second.get`:

- Isti popis i isti pristup kao `work.versions.get`. Dok su imena zadatka skrivena, minuta predaje i podatak je li došla nakon roka su `null`; inače nose iste vrijednosti kao prije.
- Prva inačica ne može reći da podatak nedostaje, pa za rad sa skrivenim imenima odgovara 503.

## Pohrana

- `evidence.revision_point`: jedan naziv po reviziji (ključ dokument, ustanova, revizija), strani ključ na `evidence.document_revision`, prisilni RLS s jednom politikom vlasnika, samo dodavanje (UPDATE, DELETE i TRUNCATE odbijaju okidači).
- Pisanje ide samo kroz `app.record_revision_point`, čitanje samo kroz `app.read_work_version_points` (najviše 201 revizija po pozivu); obje izvršava samo `ductus_app`, a identitet i ustanova dolaze iz `current_actor()`, nikad iz parametra.
- Format evidencije (v4) se ne mijenja: svaka spremljena revizija već jest točka, a redak joj samo daje naziv.

## Granice

- Točka spremljena nakon predaje ne pojavljuje se u popisu jer popis reže točke na predanoj reviziji (postojeće ponašanje); ruta tada i dalje vraća `saved`. Klijent bi inače dao potvrdu za točku koja se ne vidi, pa WEB zadatak „Spremi točku” mora to obraditi (npr. gumb nedostupan nakon predaje ili poruka uz potvrdu). Otvoreno za WEB.
- Granica prototipa od 10 točaka nije na poslužitelju; broj je ograničen brojem revizija, a naziv s 80 znakova.
- Nazivi točaka nisu u izvozu podataka studenta; to je zaseban zadatak ako se traži.
- Studentova bilješka uz imenovanu verziju ima svoje rute i svoj ugovor: [version-note-v1](version-note-v1.md).
