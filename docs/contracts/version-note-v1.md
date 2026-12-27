# Bilješka uz imenovanu verziju v1

**Status: ugovor zadatka ED-POB-54-SRV** (`Risk: critical`). Student uz verziju kojoj je dao naziv ([revision-point-v1](revision-point-v1.md)) čuva kratku bilješku, npr. zašto je verziju spremio. Usporedba verzija i imenovane točke već postoje; ovo je samo bilješka. Ugovor je aditivan: dvije nove rute, a nijedna postojeća ruta ni polje se ne mijenja. API 1.501.0; brisanje vlastite bilješke nakon izlaska 1.504.0.

Kod:

- migracije `db/main/migrations/20261229120000_version_note.sql` i `20261229150000_version_note_own_deletion.sql`, pgTAP `db/main/tests/532-version-note.sql`;
- ugovor `server/contracts/routes/version-notes.ts`, vektori `server/contracts/vectors/work.version-notes.get.json` i `work.version-note.put.json`;
- priključak baze `server/database/version-notes/`, HTTP rub `server/http/version-notes/`;
- lažni dev server `packages/test-fakes/dev-server/versions-routes.ts`.

## Rute

| Ruta                                                         | Operacija                | Tijelo     | Odgovor 200                     |
| ------------------------------------------------------------ | ------------------------ | ---------- | ------------------------------- |
| `GET /api/v1/works/{documentId}/version-notes`               | `work.version-notes.get` | —          | `{ notes, nextBeforeRevision }` |
| `PUT /api/v1/works/{documentId}/checkpoints/{revision}/note` | `work.version-note.put`  | `{ note }` | `{ revision, note }`            |

- `notes` je popis `{ revision, note }`, najnovija verzija prva, najviše 200 po odgovoru. `nextBeforeRevision` se šalje kao `?beforeRevision=` za sljedeću stranicu, a `null` znači kraj.
- `PUT` upisuje ili mijenja bilješku, a `{ "note": null }` je briše. Brisanje ne traži da verzija ima naziv. Vrijedi zadnji upis. Ponovljeni isti zahtjev nositelja daje isti ishod.
- Bilješka je običan tekst od 1 do 500 kodnih točaka u obliku NFC. Prijelom retka (LF) smije biti unutar teksta. Drugi kontrolni znakovi, bidi kontrole i izolati te razmak ili prijelom na rubu nisu dopušteni. Isto pravilo provjeravaju ugovor (osim NFC-a), `isVersionNote`, CHECK tablice i `collaboration.set_version_note`.
- Bilješke nisu na popisu verzija (`work.versions.get`) jer taj popis čita i nastavnik.
- Odbijanja: bez žive sesije 401; tuđi, nepostojeći i neispravan rad te upis uz verziju bez naziva 404 (jedan odgovor, C-23); neispravan broj verzije, upit ili tijelo 422; čuvari mutacije i tijela (400, 403, 408, 413, 415) kao na ostalim rutama; neočekivana pogreška 503.

## Tko smije

| Osoba                                  | Čita | Upisuje, mijenja i briše                   |
| -------------------------------------- | ---- | ------------------------------------------ |
| student, vlasnik rada                  | da   | da                                         |
| član tima na zajedničkom dokumentu     | da   | samo nositelj dokumenta; autor briše svoju |
| autor bilješke nakon izlaska           | ne   | samo briše svoju                           |
| nastavnik zadatka, mentor              | ne   | ne                                         |
| drugi student, drugi nastavnik, uprava | ne   | ne                                         |

Pravo upisa jednako je pravu imenovanja verzije (`app.record_revision_point`): imenuje samo nositelj dokumenta. Čitanje prati ono što kao autor rada vidi svaki trenutačni član tima. Pristup se provjerava iz odnosa pri svakom zahtjevu.

Bilješka koju je student napisao prije nego što rad postane zajednički dokument tima poslije postaje čitljiva svim trenutačnim članovima. „Privatna” u ovom ugovoru vrijedi samo prema ustanovi, a ne prema članovima tima, pa je sučelje ne zove privatnom.

Tko izađe iz tima ili kolegija, više ne čita, ne upisuje i ne mijenja bilješke, ali bilješku koju je sam zapisao (`owner_id`) i dalje smije obrisati istom rutom, s `{ "note": null }`. Rad i broj verzije ima u svojem izvozu. Odgovor je 200 samo kad je njegova bilješka upravo obrisana. Tuđa bilješka, verzija bez bilješke, nepoznat rad i ponovljeni zahtjev daju isti 404, pa odgovor ne govori postoji li tuđa bilješka (C-23). Isto vrijedi za sadašnjeg člana tima koji nije nositelj dokumenta, a bilješku je sam zapisao; on bilješke i dalje čita. Prije takvog brisanja provjeravaju se rad, njegov student, autor bilješke i zadatak, a svako odbijanje je isti 404. Bilješke obrisanog rada briše samo čišćenje podataka rada.

Nakon predaje rada bilješka se i dalje može mijenjati, jer nije dio rada. Verzije nakon predane popis verzija ne pokazuje, pa se ni njihova bilješka ne vraća na popisu i ne može se upisati. Student je i dalje dobiva u izvozu vlastitih podataka i može je obrisati.

## Što bilješka nije

Bilješka nije dio evidencije ni predaje. Ne ulazi u segmente, revizije, potvrde, sažetke, predani rad ni u jedan izvoz rada, a njezina promjena ne mijenja nijedan od tih zapisa.

## Pohrana, brisanje i izvoz

- `collaboration.version_note`: jedan redak po verziji, prisilni RLS s jednom politikom vlasnika sheme. Klijent tablicu ne dira; `ductus_app` smije izvršiti samo `list_version_notes` i `set_version_note`.
- Briše se s podacima rada (`collaboration.purge_orphan_work_data`) i čeka iste pravne zastoje.
- Ulazi u studentov izvoz vlastitih podataka (`profile.my-data-exports.post`, dio `versionNotes`) jer je njegov osobni zapis (S-4 u [student-studio-v1](student-studio-v1.md)): samo bilješke koje je napisao sam (`owner_id`), nikad tuđe, i one uz verzije nakon predane. Naziva verzija u tom izvozu nema.
- Pri izlasku ustanove bilješka je prema ustanovi privatna i ne predaje se ustanovi (nije u `app.institution_exit_sources`; iznimka s razlogom je u `db/main/tests/345-institution-exit.sql`), kao bilježnica Studija. Naziv verzije ustanovi se predaje.
