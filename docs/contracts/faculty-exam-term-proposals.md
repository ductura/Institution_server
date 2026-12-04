# Prijedlozi ispitnih rokova

**Status: ugovor zadatka SRV-ROK-PRIJEDLOZI** (`srv-rok-prijedlozi`, `Risk: critical`). Izvor je odluka vlasnika 4. 12. 2026.: ispitni rokovi se skupljaju automatski, a čovjek ih potvrđuje jednim klikom (nalog na Ductus#2063, c.7397338662). Oblik ulaza je `ductura-local-calendar-proposal/1` (Ductus#2063 c.7396684518). Ugovor je aditivan: četiri nove rute, nijedna postojeća se ne mijenja. API 1.235.0. Gradi na [ispitnim rokovima v2](faculty-exam-terms-v2.md) (SRV-ROK-V2).

Kod:

- migracija `db/main/migrations/20261221600000_rok_prijedlozi.sql`;
- pgTAP `db/main/tests/317-faculty-exam-term-proposal.sql`, redci u `002-matrix-coverage.sql` i `030-institution-access-matrix.sql`;
- rute u `server/contracts/routes/faculty-exam-term-proposals.ts`, vektori `server/contracts/vectors/institution.faculty-exam-term-proposals.*.json`;
- priključak baze `server/database/faculty-exam-term-proposals/`, HTTP rub `server/http/faculty-exam-term-proposals/` (`createFacultyExamTermProposalRoutesFor`), montiran u `server/server.ts`;
- lažni dev server `packages/test-fakes/dev-server/faculty-exam-term-proposal-routes.ts`.

## Tok

1. Alat izvan poslužitelja (npr. ALAT-ROK-SKUPLJAC) čita javni kalendar fakulteta i piše dokument `ductura-local-calendar-proposal/1`. Poslužitelj ništa ne dohvaća izvana i poveznice nikad ne otvara.
2. Administrator ustanove učitava dokument (`POST`): uz dokument šalje ključ svog fakulteta u dokumentu, oznaku alata i popis dohvaćenih izvora (poveznica, SHA-256 dohvaćenih bajtova, vrijeme dohvata).
3. Administrator vidi prijedloge na čekanju (`GET`) i svaki potvrđuje jednim klikom (`confirm`) ili odbacuje (`reject`).
4. Potvrđen prijedlog je običan rok v2: upisuje ga `institution.add_faculty_exam_term_v2`, s istim provjerama, ulogom, ograničenjem od 500 rokova i tragom (`added_by`, `added_at`) kao rok unesen ručno. Studentski prikaz v2 ga vidi kao svaki drugi rok.

## Rute

| Ruta                                                                        | Operacija                                              | Tijelo                                     | Odgovor                                |
| --------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------ | -------------------------------------- |
| `GET /api/v1/institution/faculty-exam-term-proposals`                       | `institution.faculty-exam-term-proposals.get`          | —                                          | 200 `{ proposals }`                    |
| `POST /api/v1/institution/faculty-exam-term-proposals`                      | `institution.faculty-exam-term-proposals.post`         | dokument + `{ facultyKey, tool, sources }` | 200 `{ added, unchanged, superseded }` |
| `POST /api/v1/institution/faculty-exam-term-proposals/{proposalId}/confirm` | `institution.faculty-exam-term-proposals.confirm.post` | —                                          | 200 `{ termId }`                       |
| `POST /api/v1/institution/faculty-exam-term-proposals/{proposalId}/reject`  | `institution.faculty-exam-term-proposals.reject.post`  | —                                          | 204                                    |

Sve četiri smije samo potvrđeni administrator ustanove koji nije opozvan (inače 403), bez sesije 401. Ustanova, autor i vrijeme dolaze iz sesije i sata baze. Tuđ, nepoznat i neispravan `proposalId` su isti 404, i to tek nakon provjere uloge (onaj tko nije administrator dobiva 403 za svaki `proposalId`).

### Učitavanje

- Tijelo je sam dokument `ductura-local-calendar-proposal/1` (`schema`, `timezone` = `Europe/Zagreb`, `faculties`, `terms` i neobavezni `academicYear`, `verifiedOn`, `dateSemantics`, `demoOnly`, `notApiPayload`, `registrationNotes`, `limitations`) s točno tri dodatna ključa: `facultyKey`, `tool`, `sources`. Ništa drugo; najviše 64 KiB.
- `facultyKey` je lokalni ključ fakulteta u dokumentu (npr. `fpz`), nikad id ustanove; mora biti među `faculties`. Učitavaju se samo rokovi tog fakulteta (1 do 200); rokovi drugih fakulteta u istom dokumentu se preskaču.
- Svaki `sourceUrl` roka mora biti u `sources` (SHA-256 kao 64 mala heksadecimalna znaka, `fetchedAt` kao trenutak koji nije u budućnosti). Ključevi fakulteta, id-evi rokova i poveznice izvora su jedinstveni; dva roka istog dana i naziva se odbijaju.
- Pisani termin (`written_window`) imenuje razdoblje istog fakulteta u dokumentu kroz `parentId`; dani termina su unutar dana razdoblja. Prijedlog pamti razdoblje po njegovu danu i nazivu.
- Sve ostalo je 422 i ništa se ne učitava: učitavanje je sve ili ništa.
- Idempotentnost: rok čiji najnoviji prijedlog (na čekanju, potvrđen ili odbijen) ima isti sadržaj (polja v2, izvor i njegov SHA-256) je `unchanged` i ništa ne dodaje. Isti dokument ponovno je ponavljanje; potvrđen ili odbijen rok ne predlaže se ponovno dok mu se izvor ne promijeni. Promijenjen rok zamjenjuje (`superseded`) prijedlog na čekanju istog dana i naziva.
- Više od 1000 prijedloga na čekanju je 409.

### Potvrda jednim klikom

- Rok koji već stoji istog dana i naziva, s istim krajem, vrstom, granularnošću i razdobljem, isti je rok: potvrda vraća njegov `termId` i ništa mu ne piše (izvor i napomena ostaju).
- Svaki drugi rok koji stoji istog dana i naziva (drugi kraj ili vrsta, termin pod drugim razdobljem, v1 rok bez kraja) je 409. **Prijedlog nikad ne prepisuje, ne povlači i ne skriva potvrđeni rok.**
- Pisani termin potvrđuje se samo pod razdobljem v2 koje stoji s danom i nazivom njegova razdoblja i čiji dani obuhvaćaju dane termina (prvo se potvrdi razdoblje ili ga administrator unese ručno), inače 409. Ako razdoblje stoji s ranijim krajem nego u dokumentu, termin iza tog kraja je 409, a ne 422.
- Potvrđen prijedlog ponovno vraća isti `termId` (ponavljanje); odbijen ili zamijenjen je 409.

### Odbacivanje

- Prijedlog na čekanju postaje odbijen, s tim tko i kada; više se ne prikazuje. Ponovno odbacivanje je ponavljanje (204); potvrđen ili zamijenjen je 409.

## Tablica

`institution.faculty_exam_term_proposal`: polja v2 (`name`, `starts_on`, `ends_on`, `kind`, `granularity`, `parent_name` i `parent_starts_on` razdoblja, `scope_note`), `source_url`, `source_sha256`, `fetched_at`, `tool`, `loaded_by`, `loaded_at`, `status` (`pending`, `confirmed`, `rejected`, `superseded`), `decided_by`, `decided_at`, `term_id`. RLS je uključen i prisiljen, `ductus_app` nema nijednu ovlast nad tablicom; pišu je samo četiri definer funkcije. Redak se mijenja samo jednom (odluka) i nikad se ne briše, pa je tablica svoj trag.

## Pretpostavke

- Tijelo nije omotač (`{ calendar: … }`) nego dokument s tri dodatna ključa: generirani validatori čitaju samo jednu razinu ugniježđenosti.
- „Isti rok” znači isti dan, naziv, kraj, vrsta, granularnost i razdoblje; drukčiji izvor ili napomena ne čine novi rok i ne prepisuju se.
- Servisni put (učitavanje bez sesije administratora) nije napravljen; alat predaje dokument administratoru, koji ga učitava.
