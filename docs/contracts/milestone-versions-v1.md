# Verzije rada uz etapu (kontrolne točke za rad pisan izvan Ducture) v1

Zadatak: PROC-KT-SRV `kontrolne-tocke-uvoz-verzije` (Daniel 8. 12. 2026., nalog Ductus#2064 c.7529235211). Status: **aditivno, unatrag kompatibilno** (API 1.253.0). Migracija `20261221780000_milestone_import_version.sql`, pgTAP `db/main/tests/326-milestone-version.sql`. Rute su u `server/contracts/routes/milestone-versions.ts`, rukovatelj u `server/http/import/milestone-versions.ts`, priključak baze u `server/database/milestone-versions/`.

## Načela (Ustav v1.11)

- **C-14.** Student koji rad piše u Wordu ili LibreOfficeu uz etapu zadatka (`institution.work_milestone`, SRV-1103) učitava verziju rada kao DOCX ili ODT. Svaka potvrđena verzija vezana je uz jednu etapu i postaje kontrolna točka rada.
- **C-45.** Verzija je uvijek **uvoz**: odgovor nosi `source: "import"` i `evidenceKind: "imported"`. Nije revizija zapisa, ne ulazi u evidenciju, ne reproducira se i nikad se ne rekonstruira kao pisanje u Ducturi.
- **Postojeći uvoz.** Datoteku čitaju postojeći čitači (`server/import/docx`, `server/import/odt`, izbor po sadržaju, nikad po nazivu) u dokument v2, uz iste granice (`IMPORT_READ_LIMITS`, 2 MiB). Tok je isti: pregled, pa idempotentna potvrda s hashom pregledanog sadržaja (ADR `import-contract.md` §5), istek pregleda 60 minuta.
- **Bez metapodataka.** Ruta ne prima naziv datoteke, a čitač ne čita autora, rsid ni druge metapodatke (manifest M1, M16 ostaju zatvoreni). Čuvaju se samo dokument v2 (JCS i SHA-256), format i veličina datoteke. Od PROC-META-SRV, uz uključen prekidač ustanove (zadano isključen), uz verziju se čuva i zaseban zapis tehničkih činjenica koje datoteka sama navodi, bez imena osoba, e-mailova, naziva datoteke i vrijednosti rsid: [`import-file-facts-v1.md`](import-file-facts-v1.md).
- **C-19 i D-202.** Potvrđena verzija je studentova dok je ne pošalje na pregled (`share`). Nastavnik zadatka vidi samo poslane verzije; slanje se ne povlači.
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
- **Slanje na pregled.** Tijelo točno `{}`. 200 `{versionId, sharedMinute}`, isto i ponovno. Nepotvrđena, tuđa ili verzija pod drugom etapom: 404. Potvrđena verzija smije se poslati i nakon predaje rada (učitavanje i potvrda tada su 403).
- **Popis.** Najnovije prve, najviše 200: `versionId`, `milestoneId`, `source`, `evidenceKind`, `fileFormat`, `rawByteLength`, `confirmedMinute`, `sharedMinute` (ili `null`). Vremena su cijele minute (D-24). Nikad sadržaj ni hash.
- **Usporedba.** `from` i `to` su dva različita `versionId` (inače 422). Odgovor je oblik `work.compare.get` (`from`, `to`, `blocks`), izračunat istom usporedbom blokova (SRV-9E, `server/evidence/compare`), najviše 5000 blokova po verziji (inače 503). Verzija koju pozivatelj ne smije vidjeti: 404.

Novih kodova grešaka ni nove klase pristupa nema.

## Baza

Tri tablice u shemi `collaboration`, vlasnik `ductus_identity`, prisilni RLS s jednom politikom vlasnika, bez prava za ijednu runtime ulogu, samo dodavanje (okidači `refuse_import_rewrite`): `milestone_version`, `milestone_version_confirmation`, `milestone_version_share`. Pet SECURITY DEFINER funkcija samo za `ductus_app`: `prepare_milestone_version`, `confirm_milestone_version`, `share_milestone_version`, `list_milestone_versions`, `read_milestone_version_pair`. Etapa koja ima verziju ne briše se (okidač na `institution.work_milestone`, ZD409; `teacher.assignment-milestones.put` tada daje postojeći 409).

## Što ugovor ne odlučuje (otvoreno)

- usporedbu učitane verzije s revizijom zapisa (vezanje uvoza uz odsječak v4, ADR `import-contract.md` §6, još je zatvoreno u `server/evidence`);
- **etapa s verzijom i 409 nastavniku** (C-19, D-202): etapa koja ima bilo koju verziju, i nepotvrđenu ili neposlanu, ne briše se, pa nastavnik iz 409 na `teacher.assignment-milestones.put` može zaključiti da neka verzija postoji (ne i čija ni kakva). Isti 409 već dobiva za etapu sa stanjem. Mogućnosti za odluku: (a) ostaviti, (b) dopustiti brisanje etape čije verzije nisu poslane i te verzije odvojiti od etape, (c) brisanje etape uvijek dopustiti uz arhivu. Traži Danielovu odluku;
- dopušta li nastavnik ovo učitavanje po zadatku (zasad ga smije svaki student vlasnik za svaku etapu svog zadatka, neovisno o „Dopušten uvoz”, D-282);
- prikaz u WEB-u (zaseban WEB zadatak nakon izvatka ugovora).
