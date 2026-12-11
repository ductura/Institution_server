# Uvoz povijesti verzija iz Google Drivea uz kontrolne točke v1

Zadatak: PROC-DRIVE-SRV (nalog orkestratora na Ductus#2064, c.7589215915). Nadovezuje se na PROC-KT-SRV ([milestone-versions-v1.md](milestone-versions-v1.md)) i na uvoz iz oblaka F4-PM2-R21-SRV (M8.11, D-198). Status: **aditivno, unatrag kompatibilno** (API 1.271.0 → **1.272.0**). Temelj: Ustav C-14 „Rad pisan izvan Ducture”, izvor 2.

Ugovor je u `server/contracts/routes/cloud-import.ts`. Ruta je u `server/http/cloud-import/index.ts`, a spremište u `server/database/milestone-cloud-sources/`. Baza je `20261222110000_milestone_version_cloud_source.sql`, a pgTAP `db/main/tests/336-milestone-cloud-source.sql` s retcima u matricama `002` i `030`. Lažni dev server je u `packages/test-fakes/dev-server/cloud-import-routes.ts` i `milestone-version-routes.ts`.

## Opseg

- Radi samo **Google Drive**. OneDrive je i dalje isključen (D-198 t. 5).
- Student uvozi spremljene verzije **jednog** dokumenta koji je sam odabrao, kao verzije svog rada uz jednu kontrolnu točku zadatka.
- Pristup traži samo opseg `https://www.googleapis.com/auth/drive.file`, uz odabir datoteke kroz Google Picker. Ductura ne čita druge datoteke, mape, kontakte, e-poštu ni podatke računa.
- Ako Google dodijeli širi opseg od traženog, povratak s pristanka ne uspijeva i token se ne čuva. Uvoz tada odgovara `409 cloud_not_connected`.

## Token se koristi jednom

1. Kad uvoz krene, poslužitelj uzima token iz sesije i **odmah ga zaboravlja**. Drugi uvoz traži novu prijavu kod Googlea.
2. Kad uvoz završi, poslužitelj traži od Googlea da **opozove token**. To vrijedi za uspjeh i za svaki neuspjeh: grešku pružatelja, neispravan dokument, odbijanje baze i kvar.
3. Token nikad ne ide u bazu, odgovor ni dnevnik. Neuspjeli opoziv bilježi se samo kao fiksna poruka, bez odgovora pružatelja.
4. Ne čuvaju se ni ime datoteke, ni ID datoteke, ni račun pružatelja.

## Rute

| ID rute                                      | Metoda | Putanja                                                                                 | Pristup                   |
| -------------------------------------------- | ------ | --------------------------------------------------------------------------------------- | ------------------------- |
| `work.cloud-imports.milestone-versions.post` | `POST` | `/api/v1/works/{documentId}/cloud-imports/{provider}/milestones/{milestoneId}/versions` | `student_owner`           |
| `work.milestone-versions.cloud-source.get`   | `GET`  | `/api/v1/works/{documentId}/milestone-versions/{versionId}/cloud-source`                | `owner_or_course_teacher` |

### Uvoz

Tijelo je `{fileRef, versionIds}` (JSON, najviše 4096 bajtova). `versionIds` su 1 do 10 različitih verzija iz `work.cloud-imports.versions.get`. Isti ID dvaput daje `422 invalid_input`.

- Poslužitelj čita svaku verziju od pružatelja. Google dokument čita kao DOCX izvoz, najviše 2 MiB po verziji, i istim čitačima kao upload verzije.
- Tek kad su sve verzije pročitane, baza ih sprema u **jednoj transakciji**: sve ili nijednu.
- Odgovor `201` je `{versions: [...]}`, redom kojim su tražene. Svaka stavka je pregled kao kod `work.milestone-versions.post` (`source: "import"`, `evidenceKind: "imported"`), uz `provider` i `providerSavedAt`.
- `providerSavedAt` je vrijeme koje navodi pružatelj, odrezano na cijelu minutu u UTC-u.
- Svaka verzija ima svoje vrijeme pripreme, pa i svoj `expiresAt`: 60 minuta od tog vremena, isto koliko traži potvrda.
- Kao i kod uploadane verzije, ovdje ne odlučuje dopušta li zadatak uvoz u editor. Odbija se samo predan rad.
- Svaka verzija se zatim potvrđuje s `work.milestone-versions.confirm.post`, kao i uploadana. Student prije potvrde vidi sve verzije koje uvozi (C-14).
- Sučelje uz takvu verziju prikazuje oznaku „Uvezeno iz Google Drivea” i vrijeme pružatelja.

| Odgovor                     | Kada                                                                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `401 unauthorized`          | nema sesije                                                                                                                                 |
| `403 import_not_allowed`    | rad je predan; tada se ne sprema nijedna verzija                                                                                            |
| `404 not_found`             | tuđi, nepoznat ili neispravan rad, nastavnik, kontrolna točka drugog zadatka, datoteka ili verzija koju pružatelj ne pokazuje ovom pristupu |
| `409 cloud_not_connected`   | u sesiji nema tokena, ili ga pružatelj više ne prihvaća                                                                                     |
| `413 body_too_large`        | verzija je veća od 2 MiB                                                                                                                    |
| `422 invalid_document`      | verzija nije DOCX ni ODT koji čitači prihvaćaju                                                                                             |
| `503 cloud_import_disabled` | pružatelj nije postavljen u okruženju ili ga ustanova nije uključila                                                                        |
| `503 unavailable`           | kvar                                                                                                                                        |

Tuđi rad prolazi istu provjeru baze kao i ostale rute uvoza, i to prije ijednog poziva pružatelju i prije uzimanja tokena.

### Izvor verzije

Odgovor `200` je `{versionId, source: "import", provider, providerSavedAt}`.

- Student vlasnik čita izvor svake svoje uvezene verzije.
- Nastavnik zadatka čita ga samo za verziju poslanu na pregled (C-19, D-202).
- Verzija koja nije uvezena iz oblaka, tuđa i nepoznata verzija te neispravan ID daju isti `404`. Bez sesije je `401`, a kvar `503`.

## Baza

- Tablica `collaboration.milestone_version_cloud_source` čuva `provider` i `provider_saved_at` uz verziju etape. Ima RLS, a aplikacija u nju ne piše izravno.
- Upis ide samo kroz `collaboration.prepare_cloud_milestone_version`. Ona pripremi verziju kao uploadanu i u istoj transakciji spremi izvor. Smije samo student vlasnik, za kontrolnu točku zadatka svog rada.
- Čitanje ide kroz `collaboration.read_milestone_version_cloud_source`, s istim pravilom vidljivosti kao popis verzija.
- Zapis je **samo za dodavanje**. Brisanje uvezenog (C-14) čeka vlasnikovu odluku.

## Okruženje i stvarni studenti

- Google se uključuje varijablama `CLOUD_IMPORT_GOOGLE_CLIENT_ID` i `CLOUD_IMPORT_GOOGLE_CLIENT_SECRET`. Bez njih značajka je isključena. Prijavu aplikacije kod Googlea i tajne drži vlasnik, nikad repo. Nema plaćenih usluga.
- Ustanova uključuje izvor zasebno (PROC-DRIVE-PREKIDAC-SRV). Zadano je isključeno.
- Sa stvarnim studentima radi tek nakon pravnog mišljenja i DPIA. Dotad samo demo s izmišljenim podacima. Testovi koriste lažni OAuth i lažnog pružatelja (`test-support/cloud-drive-fake`).

## Poznate granice

- Brisanje uvezenih verzija nije dio ovog koraka.
- Opoziv tokena je zahtjev pružatelju. Ako ga Google ne potvrdi, token svejedno istječe po svom roku (najviše sat vremena), a poslužitelj ga više nema.
- Za Google dokument verzija je DOCX izvoz te revizije, a ne izvorna datoteka.
