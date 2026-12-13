# Verzije rada uz etapu (kontrolne točke za rad pisan izvan Ducture) v1

Zadatak: PROC-KT-SRV `kontrolne-tocke-uvoz-verzije` (Daniel 8. 12. 2026., nalog Ductus#2064 c.7529235211); nastavak PROC-KT-SRV-NASTAVAK `proc-kt-srv-nastavak` (odluke iz pregleda SRV#1354 c.7531235983, Daniel 12. 12. 2026. dao „da” za migraciju). Status: **aditivno, unatrag kompatibilno** (API 1.253.0; PROC-KT-SRV-NASTAVAK ne mijenja oblik ruta ni kodove grešaka). Migracije `20261221780000_milestone_import_version.sql` i `20261223530000_milestone_version_detach.sql`, pgTAP `db/main/tests/326-milestone-version.sql` i `358-milestone-version-detach.sql`. Rute su u `server/contracts/routes/milestone-versions.ts`, rukovatelj u `server/http/import/milestone-versions.ts`, priključak baze u `server/database/milestone-versions/`.

## Načela (Ustav v1.11)

- **C-14.** Student koji rad piše u Wordu ili LibreOfficeu uz etapu zadatka (`institution.work_milestone`, SRV-1103) učitava verziju rada kao DOCX ili ODT. Svaka potvrđena verzija vezana je uz jednu etapu i postaje kontrolna točka rada.
- **C-45.** Verzija je uvijek **uvoz**: odgovor nosi `source: "import"` i `evidenceKind: "imported"`. Nije revizija zapisa, ne ulazi u evidenciju, ne reproducira se i nikad se ne rekonstruira kao pisanje u Ducturi.
- **Postojeći uvoz.** Datoteku čitaju postojeći čitači (`server/import/docx`, `server/import/odt`, izbor po sadržaju, nikad po nazivu) u dokument v2, uz iste granice (`IMPORT_READ_LIMITS`, 2 MiB). Tok je isti: pregled, pa idempotentna potvrda s hashom pregledanog sadržaja (ADR `import-contract.md` §5), istek pregleda 60 minuta.
- **Bez metapodataka.** Ruta ne prima naziv datoteke, a čitač ne čita autora, rsid ni druge metapodatke (manifest M1, M16 ostaju zatvoreni). Čuvaju se samo dokument v2 (JCS i SHA-256), format i veličina datoteke. Od PROC-META-SRV, uz uključen prekidač ustanove (zadano isključen), uz verziju se čuva i zaseban zapis tehničkih činjenica koje datoteka sama navodi, bez imena osoba, e-mailova, naziva datoteke i vrijednosti rsid: [`import-file-facts-v1.md`](import-file-facts-v1.md).
- **C-19 i D-202.** Potvrđena verzija je studentova dok je ne pošalje na pregled (`share`) ili dok ne preda rad. Nastavnik zadatka vidi potvrđene verzije koje je student poslao na pregled **ili** čiji je rad predao (nalog PROC-KT: „poslao na pregled ili predao”; PROC-KT-SRV-NASTAVAK, migracija `20261223530000_milestone_version_detach.sql`). Nepotvrđenu ili isteklu verziju nastavnik ne vidi nikad. Slanje se ne povlači; povučena predaja nije predaja (`app.document_submitted`), pa nastavnik tada opet vidi samo poslane.
- **C-4.** Za poslanu verziju student i nastavnik vide isti redak i istu usporedbu.
- **Dnevnik pristupa (PRODUCT §5 pravilo 17).** Nastavnikovo čitanje sadržaja (usporedba, `read_milestone_version_pair`) upisuje redak u `audit.access_log` sa stvarnim čitateljem, površina `replay`, kao usporedba SRV-9E (`work.compare.get`); jedan redak po čitatelju, radu i petominutnom prozoru. Studentovo čitanje vlastitih verzija ne upisuje ništa. Popis bez sadržaja ne upisuje ništa (kao `work.imports.get`). Vlastita vrijednost površine (npr. `milestone_version`) bila bi nova vrijednost `surface` i traži Danielovu odluku; do tada student taj redak vidi kao „replay”.
- **C-6, C-7, C-8.** Bez ocjene, praga, boje, oznake sumnje i postotka. Usporedba daje samo blokove `unchanged`, `removed`, `added`.
- **C-23.** Tko smije odlučuje baza iz odnosa: pisanje samo student vlasnik rada, i samo uz etapu zadatka tog rada; čitanje vlasnik i nastavnik zadatka. Svi ostali, nepoznat ili neispravan rad i etapa drugog zadatka dobivaju isti 404.

## Rute

| ID rute                                | Metoda | Putanja                                                                            | Pristup                   |
| -------------------------------------- | ------ | ---------------------------------------------------------------------------------- | ------------------------- |
| `work.milestone-versions.post`         | `POST` | `/api/v1/works/{documentId}/milestones/{milestoneId}/versions`                     | `student_owner`           |
| `work.milestone-versions.confirm.post` | `POST` | `/api/v1/works/{documentId}/milestones/{milestoneId}/versions/{versionId}/confirm` | `student_owner`           |
| `work.milestone-versions.share.post`   | `POST` | `/api/v1/works/{documentId}/milestones/{milestoneId}/versions/{versionId}/share`   | `student_owner`           |
| `work.milestone-versions.get`          | `GET`  | `/api/v1/works/{documentId}/milestone-versions`                                    | `owner_or_course_teacher` |
| `work.milestone-versions.compare.get`  | `GET`  | `/api/v1/works/{documentId}/milestone-versions/compare?from=&to=`                  | `owner_or_course_teacher` |

- **Učitavanje.** Tijelo točno `{fileBase64}`. 201: `versionId`, `milestoneId`, `contentSha256`, `source`, `evidenceKind`, `fileFormat` (`docx`/`odt`), `content` (dokument v2), `rawByteLength`, `expiresAt`. 413 `body_too_large` iznad 2 MiB, 422 `invalid_document` za PDF i svako odbijanje čitača, 403 `import_not_allowed` za predan rad, 404 `not_found`.
- **Potvrda.** Tijelo točno `{contentSha256}`. 200 `{versionId, confirmedMinute}`, isto i za ponovljenu potvrdu. Kodovi su kodovi uvoza: 404 `import_not_found`, 409 `import_manifest_mismatch`, 410 `import_expired`, 403 `import_not_allowed`.
- **Slanje na pregled.** Tijelo točno `{}`. 200 `{versionId, sharedMinute}`, isto i ponovno. Nepotvrđena, tuđa, verzija pod drugom etapom i verzija čija je etapa uklonjena: 404 (isto vrijedi za potvrdu: 404 `import_not_found`). Potvrđena verzija smije se poslati i nakon predaje rada (učitavanje i potvrda tada su 403).
- **Popis.** Najnovije prve, najviše 200: `versionId`, `milestoneId`, `source`, `evidenceKind`, `fileFormat`, `rawByteLength`, `confirmedMinute`, `sharedMinute` (ili `null`; nastavnik nakon predaje vidi i verzije s `null`). Vremena su cijele minute (D-24). Nikad sadržaj ni hash. `milestoneId` verzije čija je etapa uklonjena ostaje id uklonjene etape (verzija bez etape, vidi „Uklanjanje etape”).
- **Usporedba.** `from` i `to` su dva različita `versionId` (inače 422). Odgovor je oblik `work.compare.get` (`from`, `to`, `blocks`), izračunat istom usporedbom blokova (SRV-9E, `server/evidence/compare`), najviše 5000 blokova po verziji (inače 503). Verzija koju pozivatelj ne smije vidjeti: 404.

Novih kodova grešaka ni nove klase pristupa nema.

## Baza

Tri tablice u shemi `collaboration`, vlasnik `ductus_identity`, prisilni RLS s jednom politikom vlasnika, bez prava za ijednu runtime ulogu, samo dodavanje (okidači `refuse_import_rewrite`): `milestone_version`, `milestone_version_confirmation`, `milestone_version_share`. Pet SECURITY DEFINER funkcija samo za `ductus_app`: `prepare_milestone_version`, `confirm_milestone_version`, `share_milestone_version`, `list_milestone_versions`, `read_milestone_version_pair`. Od `20261223530000` jedno pravilo, interna funkcija `collaboration.milestone_version_seen_by_teacher` (bez prava za ijednu ulogu), odlučuje i što nastavnik vidi i koja etapa ostaje: potvrđena verzija, poslana na pregled ili rad predan. Strani ključ verzije na etapu je uklonjen; zapis verzija i dalje je samo dodavanje.

## Uklanjanje etape

Uklanjanje etape nastavniku ne smije otkriti postojanje verzije koju ne vidi (odluka iz pregleda SRV#1354, t. 2). Okidač `work_milestone_keeps_versions` na `institution.work_milestone` odbija brisanje (ZD409) samo kad etapa ima verziju koju nastavnik vidi. Tri rute koje uklanjaju etape tada daju postojeći 409 `conflict`, bez ikakvog podatka o verziji (ni broja, ni id-a, ni stanja):

| Ruta                                      | Funkcija baze                          |
| ----------------------------------------- | -------------------------------------- |
| `teacher.assignment-milestones.put`       | `app.replace_assignment_milestones`    |
| `work.milestones.delete`                  | `app.delete_work_milestone`            |
| `work.milestone-plan.apply-template.post` | `app.apply_milestone_template_to_work` |

Etapa čije su verzije samo pripremljene, istekle ili potvrđene a neposlane (u radu koji nije predan) uklanja se kao etapa bez verzija. Te verzije ostaju u zapisu (ništa se ne briše ni ne prepisuje) i postaju verzije bez etape: `milestoneId` im ostaje id uklonjene etape, student ih i dalje vidi u popisu i usporedbi, a potvrda i slanje na pregled za njih daju 404. Ako student kasnije preda rad, nastavnik vidi i potvrđene verzije bez etape. Postojeći razlozi za 409 (etapa sa stanjem ili predajom etape, predan rad kod primjene predloška, institucija bez predloška) ostaju kakvi jesu. Potvrda i slanje zaključavaju etapu (`FOR KEY SHARE`), pa istodobno uklanjanje ili čeka i odbija poslanu verziju, ili prolazi i verzija ostaje bez etape.

## Što ugovor ne odlučuje (otvoreno)

- usporedbu učitane verzije s revizijom zapisa (vezanje uvoza uz odsječak v4, ADR `import-contract.md` §6, još je zatvoreno u `server/evidence`);
- dopušta li nastavnik ovo učitavanje po zadatku (zasad ga smije svaki student vlasnik za svaku etapu svog zadatka, neovisno o „Dopušten uvoz”, D-282);
- prikaz u WEB-u (zaseban WEB zadatak nakon izvatka ugovora).
