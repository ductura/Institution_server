# @ductura/contracts

Ugovor API-ja `/api/v1` za klijente (preloader, web), U10 (DAN-742): klijent `createClient`, tipovi operacija, validatori ulaza (`VALIDATORS`, `validateInput`) i dokument `openapi/v1.json` (verzija API-ja je njegov `info.version`).

- Sve je generirano iz `server/contracts` (`pnpm contracts:generate`); paket ga samo ponovno izvozi ([index.ts](index.ts)). Jedini ručno pisani dio su priključci editora (niže).
- Vektori ID-a rada (DAN-942): `@ductura/contracts/vectors/work-id.json`, podatak bez koda. Svaki vektor ima `name`, `check` (`isWorkId` ili `workIdFromPath`), `input` ili `repeat` (`text` ponovljen `count` puta, 1 do 1024), `accepted` i, za prihvaćen put, `id` (dekodirani ID). Klijent ih prolazi svojom provjerom; server isti JSON čita s diska u [work-id-vectors.test.ts](work-id-vectors.test.ts), koji odbija i datoteku s viškom, manjkom ili krivim poljem. Znakovi izvan ispisivog ASCII-ja su `\uXXXX` escape; neparni surogat (`\ud800`) JavaScript čita kao takav, a čitač izvan JS-a ga može zamijeniti ili odbiti. Vektor se ne preimenuje i ne briše. **Promjena presude postojećeg vektora je lomljiva promjena koju razina izdanja (`level.ts`) vidi samo kao patch**, pa traži vlasničku odluku.
- Katalog grešaka (DAN-928): `@ductura/contracts/errors/catalog.json`, podatak bez koda. `format` je `ductura-error-catalog-v1`; `errors` su unosi `ERROR_CATALOG` iz `server/http/error-catalog.ts` (status, `code`, `messageKey`, istim redom; 401 ima dva unosa, `unauthenticated` i `session_expired`, koji se bira po kodu), a `shared` su `SHARED_ERRORS` (kodovi koje smije vratiti svaka ruta), svaki i u `errors` s istim statusom i ključem. Tekst poruke je pod `messageKey` u `locales/`. Izvor je [server/contracts/routes/error-catalog.json](../../server/contracts/routes/error-catalog.json), ista datoteka iz koje server gradi `ERROR_CATALOG` i `SHARED_ERRORS`; [error-catalog.test.ts](error-catalog.test.ts) je čita strogo i uspoređuje s onim što je server izgradio. Kod se ne preimenuje i ne briše bez lomljive promjene.
- Neuspjela prijava (DAN-1081): `@ductura/contracts/auth/sign-in-failure.json`, podatak bez koda. `format` je `ductura-sign-in-failure-v1`.
  - Neuspjela prijava (`auth.login.get` ili `auth.callback.get`) završava s 303 na `page` (`/aplikacija/prijava`) s upitom `param` (`greska`) i točno jednom oznakom iz `codes` (`login_failed`, `provider_unavailable`).
  - Svaka oznaka ima `messageKey` teksta u `locales/`.
  - Klijent oznaku čita samo odavde, a drugu vrijednost parametra smatra nepoznatom.
  - Server to odredište šalje od DAN-1081-Sb.
  - Izvor je [server/contracts/routes/sign-in-failure.json](../../server/contracts/routes/sign-in-failure.json). Oznaka se ne preimenuje i ne briše bez lomljive promjene.
- Oblik dokumenta v5 (ED-OGL-POPISI-SRV): `@ductura/contracts/document/format-v5.json`, podatak bez koda. `format` je `ductura-document-format-v5`.
  - `schemaVersion` (5), `stepFormat` (`ductus-edit-steps-v5`), `paragraphAlignments`, `maxParagraphIndent`, `listLevels`, `orderedListStyles`, `bulletListStyles`, `maxListStart` i `markOrder` su konstante dokumenta v5 ([ugovor](../../docs/contracts/document-schema-v5.md)).
  - `maxImageAltCodePoints` (500), `columnWidthUnit` (100), `minColumnWidth` (10) i `chartKinds` (`bar`, `line`) su granice neobaveznih polja tablice i slike (ED-POB-64-SRV). Klijent ta polja ne šalje dok ih ne zna i replay (ugovor, odjeljak 11.1).
  - Izvor je [server/contracts/routes/document-format-v5.json](../../server/contracts/routes/document-format-v5.json); test ga veže za konstante domene. Vrijednost se ne mijenja bez nove verzije sheme, a popisi izvora smiju dobiti novu vrstu ili polje.
  - `sourceTypeFields` nosi svih petnaest vrsta izvora (ED-FAK-04-SRV). `sourceTypesNotWritten` su vrste koje server čita, ali ih u rad još ne prima: klijent ih ne nudi. Taj se popis samo skraćuje i smije biti prazan. Ispis vrste iz `sourceTypesWithoutStyleRule` ne slijedi pravilo nijednog stila i klijent ga tako ne smije nazvati.
- Vektori ruta i lažni server nisu ovdje: to su testne zamjene u `@ductura/test-fakes`.
- Glavna verzija paketa nije niža od glavne verzije `API_VERSION` (DAN-869). Paket 2.0.0 nosi lomljive promjene TypeScript tipova (`SharedErrorCode`, `SHARED_ERRORS`, novi članovi postojećih tipova); API ostaje v1 (`API_VERSION` 1.x, rute `/api/v1`).
- Objava: [scripts/release](../../scripts/release/README.md). U repou je paket `private`; objavljuje se samo pripremljena kopija.

## Priključci editora (LM-E4-SRV)

Isti editor radi u ustanovi i samostalno, a sve vanjsko dobiva kroz šest priključaka ([LEKTA-MOTOR.md](https://github.com/ductura/.github/blob/main/docs/plan/LEKTA-MOTOR.md), E4). Paket daje njihove tipove i `EDITOR_PORT_OPERATIONS`: koje operacije smije zvati adapter ustanove. Nema nove rute ni promjene postojeće.

| Priključak  | `InstitutionEditorPorts`                                              | `StandaloneEditorPorts`                                                              |
| ----------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `saving`    | `EditorEvidencePort`: dnevnik na uređaju i evidencija na poslužitelju | `EditorFilePort`: dnevnik na uređaju i datoteka (`.ductura`, `.docx`)                |
| `rules`     | `EditorAssignmentRulesPort`: pravila zadatka i Lektin paket           | `EditorPackageRulesPort`: samo Lektin paket po profilu                               |
| `checks`    | `EditorChecksPort`: Lekta na uređaju                                  | isto                                                                                 |
| `sources`   | `EditorSourcesPort` preko API-ja                                      | isti oblik izravno prema katalogu; `null` do privole                                 |
| `assistant` | `EditorAssistantPort` i `EditorRecordTransfer`                        | isti oblik s vlastitim ključem; `null` bez ključa; `recordTransfer` je uvijek `null` |
| `signIn`    | `EditorAaiSessionPort`: čita sesiju AAI@EduHr                         | `EditorLocalProfile`: bez prijave, samo ime dnevnika `local:…`                       |

- Oblici odgovora izvedeni su iz `Operations`, pa promjena rute mijenja i priključak.
- Provjera, pravilo i nalaz ovdje se ne definiraju: `Report` je Lektin tip koji daje klijent. Tipove dnevnika, pogona slanja i otvaranja rada isto daje klijent (`EditorPortTypes`).
- Samostalni editor nema evidenciju, potvrdu ni sesiju. Spremanje u datoteku zato nema ishod koji bi se mogao prikazati kao sinkronizirano, a miješanje ljuski ne prolazi `tsc`.
- Lokalni profil nije način prijave (D-09): ne prima vjerodajnice i ne otvara nijednu rutu.
- Vlastiti ključ pružatelja ostaje u adapteru; priključak ga ne prima i ne vraća.

## Instalacija bez tokena (DAN-966)

Svaka objavljena verzija je i `.tgz` na javnom GitHub Releaseu svoje oznake (npr. `contracts-v4.0.0`), pa instalacija ne traži token (GitHub Packages ga traži i za javne pakete):

```sh
pnpm add https://github.com/ductura/Institution_server/releases/download/contracts-v4.0.0/ductura-contracts-4.0.0.tgz
```

Tarball je isti onaj koji je `publish.yml` provjerio i objavio; njegov sha256 je u bilješci izdanja.

## Izdanje 9.0.0

Glavno izdanje nakon `contracts-v8.4.0` (OpenAPI 1.521.0 → 1.530.0). API ostaje v1 i nijedna operacija nije uklonjena. `collaboration.suggestion-reject.post` prima i razlog odbijanja, pa se postojeći tip mijenja. Nove su operacije za pravilo kašnjenja i zakašnjele predaje, razloge odbijenih prijedloga i provjereni izvoz tablice. Klijent i generirane provjere odgovora nadogradite zajedno.

## Izdanje 8.0.0

Od oznake `contracts-v7.1.0` OpenAPI je prešao s 1.453.0 na 1.515.0. Nadogradite klijent i generirane provjere odgovora zajedno. Promijenjene su sheme izvora, mjesta komentara i imenovanih verzija rada. Dodani su i pregled uvoza iz Worda, čitanje pravila predaje i spremanje izgleda po računu. Stari klijenti sa zatvorenim shemama mogu odbiti nove odgovore.

## Izdanje 7.0.0

Glavno izdanje nakon `contracts-v6.0.0` (OpenAPI 1.444.0 → 1.452.0). API ostaje v1 i nijedna operacija nije uklonjena. Odgovori su zatvoreni, pa klijent iz 6.x odbija odgovor čim stigne novo polje.

- `version` u `package.json` je `7.0.0` (dno majora). „Automatsko izdanje” (`release.yml`) dotad staje s `contracts:major`; oznaku `contracts-v7.0.0` stvara vlasnik ili orkestrator po njegovu odobrenju.
- **Nova neobavezna polja u postojećim operacijama** (prijelomno po pravilu klasifikatora):
  - `offByFaculty` (`true`: fakultet je isključio bilježenje ritma, D-338; `source` tada izostaje) u odgovoru 200: `teacher.input-rhythm.get`, `.put` i `.delete`, `teacher.course-input-rhythm.get` i `.put`, `work.input-rhythm-setting.get`;
  - `rubricVersion` i `justificationRubricVersion` (inačica rubrike po kojoj je ocjena dana, OC-7) u svakom zapisu ocjene: `student.work-grade.get`, `teacher.work-grade.get`, `teacher.work-grade.put`;
  - `rubricVersion` u tijelu zahtjeva `teacher.work-grade.put`: inačica koju je nastavnik vidio. Ako u međuvremenu vrijedi druga, odgovor je 409 i ništa se ne zapisuje. Bez polja se ne uspoređuje.
- **Ponašanje se mijenja uz isti oblik:**
  - `work.input-rhythm.delete` uvijek odgovara 404: ritam briše fakultet svojim rokom, a ne student (D-338);
  - `institution.origin-threshold.put` za `typed`, a `institution.origin-threshold-second.put` i za `unknown_input`, odgovara 422, jer te vrste više nemaju prag (D-343, D-345);
  - čitanja pragova te vrste više ne vraćaju, ni kad je prag prije bio postavljen: `institution.origin-thresholds.get` i `work.origin-thresholds.get` bez `typed`, a `institution.origin-thresholds-second.get` i `work.origin-thresholds-second.get` bez `typed` i `unknown_input`;
  - u `work.origin-thresholds.get` `measuredPercent` za `pasted_unknown` više ne sadrži `unknown_input`, pa može biti manji od udjela iste vrste u `work.origin-composition.get`. Tko oba broja prikazuje zajedno, treba objasniti razliku;
  - usporedba rada (`work.origin-thresholds.get` i `work.origin-thresholds-second.get`) izostavlja vrste koje je kolegij isključio (`teacher.course-origin-threshold-kinds.put`, R-122), pa prazna usporedba više ne znači nužno da fakultet nema pragova.
- **Nove rute:** `institution.admin-ai-records.get`, `institution.admin-ai-record.put`, `institution.admin-ai-record-check.post`, `institution.admin-rhythm-units.get`, `institution.admin-rhythm-unit.put`, `sources.hrcak-search.post`, `work.export-rules.get`, `work.export-text.get`.

## Izdanje 6.0.0

Glavno izdanje za rad v5 (ED-OGL-POPISI-SRV-2; vlasnikova odluka (A), Ductus#2074 c.7859574659). API ostaje v1 (`API_VERSION` 1.386.0, rute `/api/v1`).

- `version` u `package.json` je `6.0.0` (dno majora). Izdanje 5.0.0 nije označeno, pa linija 5.x izostaje.
- Prijelomna promjena: `evidence.open.post`, odgovor 200, `workSchemaVersion` je `1 | 2 | 3 | 4 | 5`. Rad v5 šalje `5` kao što rad v4 šalje `4`, bez `schemaVersion`. Iscrpan `switch` nad tim poljem treba novu granu.
- `pnpm contracts:breaking` to proširenje propušta samo kao zapisanu iznimku (`APPROVED_WIDENINGS` u `server/contracts/breaking.ts`): točno ta grana dodana na kraj te unije te rute. Svaka druga promjena tog polja i dalje je lomljiva.
- „Automatsko izdanje” (`release.yml`) na `main`-u staje s `contracts:major`; oznaku `contracts-v6.0.0` stvara samo vlasnik.

## Izdanje 3.0.0

Glavno izdanje nakon `contracts-v2.11.0` (OpenAPI 1.24.0 → 1.195.0). API ostaje v1: rute su i dalje pod `/api/v1`, nijedna operacija nije uklonjena ni premještena, a postojećim operacijama nisu promijenjeni statusi ni kodovi grešaka (`x-errors`).

- `version` u `package.json` je već `3.0.0` (dno majora); objavljena verzija je verzija oznake ([scripts/release](../../scripts/release/README.md), DAN-804).
- „Automatsko izdanje” (`release.yml`) na `main`-u za ovu promjenu staje s `contracts:major` i čeka vlasnika. Oznaku `contracts-v3.0.0` stvara samo vlasnik; ona pokreće `publish.yml`.

Prijelomne promjene (ono što `release:level` vidi kao major):

- `SharedErrorCode` i `SHARED_ERRORS`: novi zajednički kod `session_idle_expired` (401) koji smije vratiti svaka ruta. Iscrpan `switch` nad `SharedErrorCode` ili `Result["code"]` treba novu granu.
- `profile.me.get` (`GET /api/v1/me`): nova **obavezna** polja odgovora `journalScope` i `sessionTag` (64 heksadecimalna znaka). Klijent koji odbija nepoznata polja mora ih prihvatiti.
- `collaboration.comments.post`: tijelo je proširilo `anyOf` novom varijantom (opći komentar, `anchor: null`) i neobaveznim poljem `revision` (obavezno za nastavnika); odgovor ima neobavezna polja `comments[].kind` (`must`, `sugg`, `q`, `praise`) i `comments[].revision`.
- Nova neobavezna polja u postojećim operacijama. Po pravilu klasifikatora svaki novi član postojećeg tipa je major, jer suzi `keyof`, `Required` i iscrpne provjere, a klijent koji odbija nepoznata polja ih mora poznavati:
  - `evidence.commit.post`: tijelo `resolution` (`kind: "keep_local"`, `conflictBaseRevision`); odgovori 200 i 202 `duplicate: true`;
  - `evidence.open.post`: odgovor `schemaVersion`, `workSchemaVersion`, `revisionZeroHash`, `documentKind`, `workKind`, `slidesSchemaVersion`, `sheetSchemaVersion`, `lastSignedAt`;
  - `evidence.replay.post`: odgovor `resolutions` (po hashu segmenta `kind: "keep_local"` i `conflictBaseRevision`);
  - `institution.assignment-versions.post`: tijelo `documentKind` i `workKind`;
  - `platform.status.get`: odgovor `maintenanceWindows[]` (`startsAt`, `endsAt`);
  - `student.assignment-work.get`: odgovor `assignments[].lateException.untilAt`;
  - `student.assignments.get`: odgovor `courses[].academicYear`, `courses[].groups[]`, `courses[].teachers[]` te `assignments[].workType`, `mentor`, `extendedDueAt`, `documentKind`, `workKind`, `isPractice`.
- `ROUTE_TABLE` i `Operations`: 360 novih operacija (54 → 414). Nova ruta je inače minor, ali je `scripts/generate-contracts.ts` mijenjan od 2.11.0, pa klasifikator cijelu tablicu vodi kao major. `OperationId` je širi: `Record<OperationId, …>` ili iscrpan `switch` treba nove grane.

Nelomljivo (patch): `README.md`, `errors/catalog.json` (novi unos `session_idle_expired`, 401), `auth/sign-in-failure.json`, generirani `client.js` i `validate.js`.

## Lokalna provjera kandidata za izdanje

Na commitu odabranom za izdanje pokreni `pnpm install --frozen-lockfile`. Verziju kandidata proslijedi kao `RELEASE_VERSION`. Sljedeći primjer u PowerShellu gradi tarball ugovora 3.0.0:

```powershell
$env:RELEASE_VERSION = '3.0.0'
pnpm release:tarball contracts
$env:RELEASE_VERSION = $null
```

Naredba provjerava sadržaj tarballa i ispisuje njegov SHA-256. Iz novog direktorija s vlastitim `package.json` instaliraj `dist/release/tarball/ductura-contracts-4.0.0.tgz` preko njegove apsolutne putanje i učitaj javne izvoze:

```powershell
$tarball = 'C:\putanja\do\ductura-contracts-4.0.0.tgz'
npm install --ignore-scripts $tarball
@'
import { createClient } from "@ductura/contracts";
import api from "@ductura/contracts/openapi/v1.json" with { type: "json" };
console.log(typeof createClient, api.info.version);
'@ | node --input-type=module
```

Oznaku provjerava `pnpm release:tag` (u `publish.yml`): `contracts-v4.0.0` prolazi na commitu koji je predak `origin/main`, a `contracts-v3.8.0` pada jer je ispod `version` iz `package.json`. SHA-256 tarballa ovisi o commitu oznake (README je u tarballu), pa je mjerodavan onaj iz `publish.yml`.

Za scenarije predaje koristi `@ductura/test-fakes/fake-server` pripremljen iz istog commita (`pnpm release:tarball test-fakes`). Prije drugog pakiranja kopiraj prvi tarball jer naredba isprazni izlazni direktorij. Među vektorima je `student.submission-notes.post` / `unknown-field`, koji očekuje 422 za napomenu s dodatnim poljem `declaration`. Potvrda izjave u ovom valu živi u pregledniku.
