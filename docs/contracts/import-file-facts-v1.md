# Činjenice iz metapodataka uvezene datoteke v1

Zadatak: PROC-META-SRV `cinjenice-metapodataka-uvoza` (nalog orkestratora na Ductus#2064, c.7588747530; odluka vlasnika 8. 12. 2026., c.7529298726: „broj 2 otvori zadatak i to mijenjamo”). Nadovezuje se na PROC-KT-SRV ([milestone-versions-v1.md](milestone-versions-v1.md)). Status: **aditivno, unatrag kompatibilno** (API 1.265.0 → **1.266.0**). Temelj: Ustav v1.13 (8. 12. 2026.), C-14 „Rad pisan izvan Ducture” t. 1, C-45 i N-1; Ustav v1.11 C-4, C-6 do C-9, C-12 i C-13.

Zapis ugovora je `server/contracts/import/file-facts.ts` (`ImportFileFactsV1`), čitač `server/import/file-facts/`, baza `20261221870000_milestone_version_file_facts.sql`, pgTAP `db/main/tests/332-milestone-file-facts.sql` i retci u matricama `002` i `030`. Ruta je u `server/http/import/milestone-versions.ts`, spremište u `server/database/milestone-file-facts/`, lažni dev server u `packages/test-fakes/dev-server/milestone-version-routes.ts`.

## Svjesna izmjena M1/M16

Do sada je ugovor uvoza ([ADR import-contract](../adr/import-contract.md), M1 i M16) zatvarao svaki metapodatak datoteke. Vlasnik je 8. 12. 2026. odlučio to promijeniti. Izmjena je uska:

- **Manifest uvoza ostaje isti.** Manifest v1 i v2 i njihova tri hasha ne mijenjaju se. M1 i M16 i dalje odbijaju `author`, `lastModifiedBy`, `w:author`, `rsid`, `fileName`, `email` i `manifestSha256`. Sada odbijaju i svaki ključ zapisa činjenica (`manifest.test.ts`, „M1/M16: the manifest refuses the file-fact key …”).
- **Činjenice su zaseban zatvoren zapis** (`ImportFileFactsV1`). Čuva se uz verziju etape, ne ulazi ni u jedan hash, ni u sadržaj dokumenta ni u evidenciju pisanja.
- Test „M1/M16: the file-facts record is exactly the list of Ustav v1.13 C-14 t. 1” veže točan popis ključeva. Svaki drugi ključ, među njima `author`, `creator`, `dc:creator`, `lastModifiedBy`, `w:author`, `initialCreator`, `email`, `fileName`, `title`, `rsid` i `rsids`, zapis odbija.

## Što se čita, i ništa drugo

| Polje                | DOCX                                                                   | ODT                                         |
| -------------------- | ---------------------------------------------------------------------- | ------------------------------------------- |
| `createdAt`          | `docProps/core.xml` `dcterms:created`                                  | `meta.xml` `meta:creation-date`             |
| `modifiedAt`         | `docProps/core.xml` `dcterms:modified`                                 | `meta.xml` `dc:date`                        |
| `editingMinutes`     | `docProps/app.xml` `TotalTime` (minute)                                | `meta:editing-duration` (PnDTnHnMnS → min.) |
| `revisionCount`      | `docProps/core.xml` `cp:revision`, inače `docProps/app.xml` `Revision` | `meta:editing-cycles`                       |
| `application`        | `docProps/app.xml` `Application`                                       | `meta:generator` (dio prije `/`)            |
| `applicationVersion` | `docProps/app.xml` `AppVersion`, inače broj iza `/` u `Application`    | `meta:generator` (broj iza `/`)             |
| `trackedChangeCount` | broj `w:ins`, `w:del`, `w:moveFrom`, `w:moveTo` u glavnom dijelu       | broj `text:changed-region` u `content.xml`  |
| `rsidCount`          | broj različitih vrijednosti atributa `w:rsid*` u glavnom dijelu        | `null` (ODT nema rsid)                      |

- **Nikad** se ne čitaju ni ne spremaju: `dc:creator`, `cp:lastModifiedBy`, `w:author`, `meta:initial-creator`, autori praćenih promjena, e-mail, naslov, tvrtka ni ime datoteke. Čitač te elemente i atribute ne gleda. Vrijednosti rsid se samo broje i odbacuju.
- **Program je zatvoren popis:** `Microsoft Word`, `LibreOffice`, `Apache OpenOffice`, `ONLYOFFICE`, `WPS Office`, `Apple Pages`, `Google Docs` ili `other`. Slobodan tekst iz datoteke nikad ne izlazi iz čitača, pa ime osobe upisano u polje programa postaje `other` (C-12, C-13).
- **Verzija programa** je samo brojevi i točke (do četiri dijela).
- **Vrijeme** se navodi na minutu. Ako je datoteka navela zonu ili pomak, vrijeme je u UTC-u sa `Z`. Ako zonu nije navela (ODT obično piše lokalno vrijeme), ostaje bez zone, kako ga je datoteka navela.
- Činjenica koju datoteka ne navodi, ili je navodi u obliku izvan ugovora, je `null`. To uključuje ime u polju vremena, negativan broj, nepostojeći datum i broj veći od granice.

## Što činjenice nisu (N-1, C-6 do C-9, C-45)

- Sve su to **podaci koje navodi sama datoteka; mogu biti netočni ili izmijenjeni** (C-45). Odgovor to nosi kao `statedBy: "file"`. Sučelje uz njih prikazuje upravo tu rečenicu.
- Nijedna činjenica nije dokaz o alatu ni o autorstvu (N-1, C-9). Ductura ne otkriva alate izvan Ducture.
- Nema ocjene, praga, boje, postotka ni oznake sumnje (C-6 do C-8). Prikaz je odvojen od izvještaja „Podrijetlo teksta”.
- Student vidi iste činjenice kao nastavnik, i to prije slanja (C-4).

## Prekidač ustanove

Sa stvarnim studentima ovo radi tek nakon pravnog mišljenja i DPIA (kao Ustav v1.7/v1.9). Dotad radi samo demo s izmišljenim podacima.

- Tablica `collaboration.import_file_facts_setting` (`institution_id`, `enabled`). Bez retka, ili s `enabled = false`, prekidač je **isključen** (zadano).
- Aplikacija nema pravo na tu tablicu. Uključuje je samo operater (SQL kao vlasnik sheme), za demo ustanovu s izmišljenim podacima.
- Dok je prekidač isključen, poslužitelj ne čita nijednu činjenicu (pita bazu prije čitanja), ništa se ne sprema, a ruta odgovara `404`. Isključivanjem se skrivaju i već spremljene činjenice.
- Lažni dev server je demo s izmišljenim podacima, pa je u njemu prekidač uključen.

## Ruta

| ID rute                                  | Metoda | Putanja                                                                | Pristup                   |
| ---------------------------------------- | ------ | ---------------------------------------------------------------------- | ------------------------- |
| `work.milestone-versions.file-facts.get` | `GET`  | `/api/v1/works/{documentId}/milestone-versions/{versionId}/file-facts` | `owner_or_course_teacher` |

Odgovor `200`: `{versionId, source: "import", statedBy: "file", facts}`, gdje je `facts` zapis `ImportFileFactsV1` sa svih osam polja (svako može biti `null`).

- **Student vlasnik** čita činjenice svake svoje verzije, i prije potvrde i prije slanja na pregled (C-4).
- **Nastavnik zadatka** čita ih samo za verziju poslanu na pregled, s istim poljima (C-19, D-202).
- Tuđi rad, nepoznat ili neispravan rad ili verzija, verzija bez činjenica i isključen prekidač daju isti `404`. Bez sesije je `401`, kvar `503`.
- Čitanje ne piše dnevnik pristupa, kao ni popis verzija. Činjenice nisu sadržaj rada; sadržaj (usporedba) i dalje se bilježi.

## Upis

`work.milestone-versions.post` se ne mijenja ni na žici ni u ugovoru. Nakon što baza pripremi verziju:

1. poslužitelj pita bazu je li prekidač uključen (`collaboration.milestone_file_facts_enabled`);
2. samo ako jest, čita činjenice iz istih primljenih bajtova;
3. sprema ih kroz `collaboration.record_milestone_version_file_facts`.

Upis smije samo student vlasnik, jednom po verziji i samo prije potvrde (`ZD409` inače). Baza provjerava svako polje prije tablice. Ime u polju vremena, program izvan popisa ili e-mail kao verzija daju `ZD422`. Neuspjeh pri spremanju činjenica nikad ne ruši upload verzije: prijavljuje se, a verzija ostaje bez činjenica.

## Poznate granice

- Zatvoren popis programa je gruba podjela. Program koji nije na popisu je `other` i ne razlikuje se dalje.
- `rsidCount` broji vrijednosti u glavnom dijelu dokumenta, ne popis `w:rsids` u `settings.xml`.
- Dodatna polja `docProps/app.xml` (npr. `Company`, `Template`) i `docProps/custom.xml` se ne čitaju.
