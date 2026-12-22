# Operater i administracija u pilotu v1: prijave problema, dnevnik radnji i uloga mrežnog inženjera

SRV-ADMIN-1 `admin-dnevnik-prijave`, `Risk: critical`. Serverski dio prijedloga OA-7, OA-3 i OA-1 iz nalaza NF-7 (WEB repo, `docs/nalazi/nove-funkcije-7-operater-administracija.md`), po vlasnikovim odlukama od 23. 11. 2026. (nalog orkestratora, Ductus#2055 c.7116133441):

- **(1)** operater u pilotu dobiva zaslon u aplikaciji; uloga `network_engineer` više ne završava na „Račun bez uloge” (OA-1);
- **(4)** dnevnik radnji administratora i operatera u pilotu, samo za čitanje, bez osobnih podataka studenata (OA-3);
- **(8)** popis prijava problema u pilotu; prijavu rješava onaj kome pripada po vrsti: tehnički problem administrator fakulteta (operater ga samo čita, OP-PRAVA-PRIJAVE), pitanje o kolegiju ili zadatku nastavnik, račun i uloge administrator fakulteta; stanje „zaprimljeno” ili „riješeno” (OA-7).

Ugovor je aditivan i unatrag kompatibilan: postojeće rute i odgovori se ne mijenjaju, a jedina promjena postojeće rute je novo neobavezno polje `courseId` u zatvorenom tijelu `support.problem-reports.post` (dopuštena promjena po `server/contracts/breaking.ts`). Verzija API-ja je 1.99.0.

## 1. Prijave problema po primatelju (OA-7)

### 1.1 Kome prijava stiže

Kategoriju bira pošiljatelj pri slanju (postojeće rute `support.problem-report.post` i `support.problem-reports.post`). Baza (`identity.routed_problem_reports`, migracija `20261215100000_problem_report_routing.sql`) određuje kome prijava stiže:

| Kategorija                     | Stiže                                                                | `routedTo`          |
| ------------------------------ | -------------------------------------------------------------------- | ------------------- |
| `technical`                    | potvrđenom administratoru iste ustanove (mijenja stanje)             | `institution_admin` |
| `technical`                    | i mrežnom inženjeru (operateru) s aktivnim imenovanjem (samo čita)   | `network_engineer`  |
| `account`                      | potvrđenom administratoru iste ustanove                              | `institution_admin` |
| `course` s navedenim kolegijem | nastavničkom timu tog kolegija (`institution.is_course_team_member`) | `course_teacher`    |
| `course` bez kolegija          | potvrđenom administratoru iste ustanove                              | `institution_admin` |

Pristup nastaje iz odnosa (C-23): nastavnik vidi samo prijave o kolegiju čijem timu pripada, a ne sve prijave kategorije `course`. Uloga koju nitko nije potvrdio, opozvana uloga i opozvano imenovanje ne daju ništa. Račun koji nije ni administrator, ni mrežni inženjer, ni potvrđeni nastavnik ustanove dobiva 403; ostali dobivaju svoj popis, i kad je prazan. Račun koji je i administrator i operater čita tehničku prijavu kao administrator (`routedTo` je `institution_admin`), pa je smije mijenjati. Oblik odgovora se time ne mijenja.

### 1.2 Što čitatelj vidi

Samo ono što je pošiljatelj upisao (`description`) i zatvoreni tehnički kontekst prijave (`route`, `appVersion`, `browser`, `syncState`), kategoriju, vrijeme, `courseId` za prijavu o kolegiju i stanje. Nijedno polje ne imenuje pošiljatelja; tablica i dalje nikome osim pošiljatelju ne daje redak izravno (`problem_report_own_read`).

### 1.3 Stanje

Prijava je `received` („zaprimljeno”) dok je administrator ili nastavnik kome stiže ne označi `resolved` („riješeno”); može se vratiti na `received`. Svaka promjena je redak u `identity.problem_report_status_event` koji se samo dopisuje (okidači `audit.reject_change` odbijaju izmjenu, brisanje i pražnjenje i vlasniku). Čitatelj vidi vrijeme zadnje promjene, ulogu onoga tko ju je napravio (`statusChangedByRole`) i je li to bio on sam (`statusChangedByMe`), nikad ime.

### 1.4 Rute

| Operacija                            | Metoda i putanja                                  | Pristup     | Odgovor                                                 |
| ------------------------------------ | ------------------------------------------------- | ----------- | ------------------------------------------------------- |
| `support.problem-reports.get`        | `GET /api/v1/problem-reports`                     | `signed_in` | `{ reports: RoutedProblemReport[], truncated }`, do 500 |
| `support.problem-report-status.post` | `POST /api/v1/problem-reports/{reference}/status` | `signed_in` | `{ reference, status, statusChangedAt }`                |
| `support.problem-reports.post`       | `POST /api/v1/problem-reports` (postoji)          | `signed_in` | novo neobavezno polje `courseId`                        |

`support.problem-report-status.post` prima točno `{status}`, najviše 256 bajtova. Isto stanje ponovno ne zapisuje ništa i vraća vrijeme postojećeg stanja (`null` ako se nikad nije mijenjalo). Prijava koja pozivatelju ne stiže (druga vrsta, drugi kolegij, druga ustanova, nepostojeća) je 404; neispravna oznaka ili stanje 422; račun bez položaja čitatelja 403. Operater (mrežni inženjer) samo čita: račun čija je jedina čitateljska uloga mrežni inženjer dobiva 403 prije traženja reference (ništa se ne saznaje o referenci), a prijava koja mu stiže samo kao operateru također 403. Mrežni inženjer koji je i nastavnik mijenja prijave o svom kolegiju.

`courseId` u `support.problem-reports.post` smije stajati samo uz `category: "course"` i samo za kolegij pošiljatelja (upisani student ili član tima); inače 422, a odgovor ne otkriva postoji li kolegij.

## 2. Dnevnik radnji administratora i operatera (OA-3)

`GET /api/v1/institution/admin-actions` (`institution.admin-actions.get`, pristup `institution_admin`) daje potvrđenom administratoru ustanove do 500 unosa, najnovije prve (`truncated` kaže da ih ima još). Drugi dobivaju 403.

Unos: `at`, `actorRole` (`institution_admin`, `registry_clerk`, `operator`), `action`, `subjectRole` (samo za radnju nad ulogom: `teacher`, `institution_admin`, `network_engineer`, `registry_clerk`) i `outcome`. Nema osobe, studenta, rada, slučaja, zahtjeva ni slobodnog teksta (tablica prava: `view_access_logs` za administratora je `own_institution_summary`).

**Potvrda uvoza popisa (SRV-ADMIN-2B, migracija `20261217130000_admin_action_log_roster_import.sql`).** `app.admin_action_log()` u bazi sada ima vrstu radnje `roster_import_confirmed` i četiri stupca (`course_id`, `enrolled_count`, `already_enrolled_count`, `skipped_count`; NULL za sve druge radnje): vrijeme, uloga `institution_admin`, id kolegija (bez naziva) i brojevi upisanih, već upisanih i preskočenih. Izvor je `institution.roster_import`, koji se mijenja samo potvrdom, pa se unos ne može izmijeniti ni obrisati; vidljivi su i uvozi potvrđeni prije migracije. Zapis je samo potvrda koja je stupila na snagu: pregled, ponovljena potvrda (vraća prvi rezultat), odbijena i istekla potvrda ne ostavljaju unos. Ne bilježi se ni osoba koja je potvrdila ni student ni redak datoteke. pgTAP: `db/main/tests/240-admin-action-log-roster-import.sql`.

**Tko je radio i stranice (NF-A-DNEVNIK-IMENA-SRV, API 1.260.0, migracija `20261221830000_admin_action_log_actor_name.sql`).** Unos dobiva `actorName`: ime i prezime računa koji je radnju napravio (`identity.person_name`, samo račun iste ustanove), a `null` za operatera i za račun bez imena; u `institution.admin-actions.get` polje je neobavezno (aditivno). Osoba, student, rad, slučaj ili kolegij na koji se radnja odnosi i dalje nisu imenovani. Nova ruta `GET /api/v1/institution/admin-actions/page` (`institution.admin-actions.page.get`) daje isti dnevnik po stranicama od 50, uz filtar `action`, `since`, `until` i `page`, s `total`; stranica iza zadnje je 404, neispravan upit 422. pgTAP: `db/main/tests/328-admin-action-log-actor-name.sql`.

**Objavljuje ih druga inačica.** `contracts:breaking` (odluka vlasnika, zatvorena zaštita) odbija novu vrijednost `action` i novo obavezno polje u postojećem odgovoru, pa `institution.admin-actions.get` ostaje na postojećem ugovoru, a njezin upit izostavlja `roster_import_confirmed` i svaku kasniju vrstu. Sve vrste (ARH-S9d) vraća nova ruta `GET /api/v1/institution/admin-actions-v2/page` (`institution.admin-actions-second.page.get`), s istim filtrom i stranicama te dva dodatna neobavezna filtra: `actorRole` (uloga koja je radnju napravila, vrijednosti iz odgovora) i `actorName` (dio imena osobe koja je radnju napravila, 2 do 100 znakova, bez obzira na velika slova i dijakritike; doslovan tekst, pa su `%`, `_` i `\` obični znakovi). `total` i stranice računaju se s filtrom, a po imenu se nalazi samo ono što popis prikazuje kao `actorName`: operater i račun bez imena nikad; radnje operatera jednako imaju `GET /api/v1/ops/operator-actions-v2` i `GET /api/v1/institution/operator-actions-v2`. Isporučuje se tek kad je web PR #2881 u upotrebi: web nove vrste vidi samo ako čita drugu inačicu. Pitanje smiju li se nove vrste prikazivati administratoru ustanove i operateru time je zatvoreno: smiju (odluka korisnika od 22. 12. 2026., [Ductus#2077, c.7951001144](https://github.com/danielrisavi77-create/Ductus/issues/2077#issuecomment-7951001144)); vidi se tko je radnju napravio i kada, bez imena studenata, bez sadržaja radova i bez identifikatora rada.

| `action`                              | Izvor (svi se samo dopisuju ili idu samo naprijed)                                                                                                                                                                                                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `role_confirmed`, `role_revoked`      | `audit.teacher_role_event`, `audit.network_engineer_event`, administratorski retci `institution.institution_role` (imenovanje i opoziv administratorom ustanove kad ih `audit.institution_admin_event` bilježi kao `appointed` odnosno `revoked`, inače operater), `app.registry_clerk` (operater na pisani zahtjev) |
| `rule_published`                      | `audit.faculty_rule_event`                                                                                                                                                                                                                                                                                           |
| `threshold_changed`                   | `audit.origin_threshold_event` (postavljen ili uklonjen)                                                                                                                                                                                                                                                             |
| `hold_placed`, `hold_released`        | `evidence.legal_hold` kroz privatnu `app.legal_hold_trail()` (skida drugi administrator ili operater na zahtjev)                                                                                                                                                                                                     |
| `export_requested`, `export_approved` | `app.student_data_export` (traži referent, odobrava administrator)                                                                                                                                                                                                                                                   |
| `roster_import_confirmed`             | `institution.roster_import` (potvrda uvoza popisa studenata, SRV-ADMIN-2B; samo u drugoj inačici stranice, vidi gore)                                                                                                                                                                                                |
| `person_offboarded`                   | `institution.person_offboarding` (odlazak osobe, PRISTUP-ODLAZAK-SRV; samo u drugoj inačici stranice, kao `roster_import_confirmed`)                                                                                                                                                                                 |
| `role_expiry_set`                     | `audit.institution_role_expiry_event` (rok uloge zadan ili promijenjen, PRISTUP-ROK-SRV; samo u drugoj inačici stranice, kao `roster_import_confirmed`; nikad datum ni razlog)                                                                                                                                       |
| `role_expiry_cleared`                 | `audit.institution_role_expiry_event` (rok uloge uklonjen, PRISTUP-ROK-SRV; samo u drugoj inačici stranice, kao `roster_import_confirmed`)                                                                                                                                                                           |
| `tool_repair_completed`               | `identity.network_tool_run` (popravak alata koji je dovršio administrator ustanove, OP-PRAVA-ALATI; samo u drugoj inačici stranice, kao `roster_import_confirmed`)                                                                                                                                                   |
| `mentorship_transferred`              | `institution.mentorship_transfer` (prijenos mentorstva i mjesta u povjerenstvu, NF-A-MENTOR-PRIJENOS-SRV; samo u drugoj inačici stranice, kao `roster_import_confirmed`)                                                                                                                                             |
| `teacher_import_confirmed`            | `institution.teacher_import` (potvrda uvoza kandidata za nastavnike, NF-A-UVOZ-NASTAVNIKA-SRV; samo u drugoj inačici stranice, kao `roster_import_confirmed`)                                                                                                                                                        |
| `institution_announcement_sent`       | `institution.institution_announcement` (obavijest ustanovi, NF-A-OBAVIJEST-SRV; samo u drugoj inačici stranice, kao `roster_import_confirmed`; nikad naslov ni tekst)                                                                                                                                                |
| `thesis_stage_changed`                | `institution.work_thesis_stage_event` (samo korak koji je napravila ustanova; samo u drugoj inačici stranice, kao `roster_import_confirmed`; nikad rad)                                                                                                                                                              |
| `thesis_form_changed`                 | `institution.work_thesis_form_event` (samo korak koji je napravila ustanova; samo u drugoj inačici stranice, kao `roster_import_confirmed`; nikad rad)                                                                                                                                                               |
| `problem_report_status_changed`       | `identity.problem_report_status_event` (samo promjena koju je napravio administrator; samo u drugoj inačici stranice, kao `roster_import_confirmed`; nikad prijava ni pošiljatelj)                                                                                                                                   |
| `institution_setting_changed`         | `settings.change` (postavka na razini ustanove; samo u drugoj inačici stranice, kao `roster_import_confirmed`; nikad postavka ni vrijednost)                                                                                                                                                                         |
| `course_group_created`                | `audit.shared_admin_action` (osnovana skupina kolegija administratorom, kroz rutu koju dijeli s nastavnikom ili mentorom, ARH-S9d; samo u drugoj inačici stranice, kao `roster_import_confirmed`)                                                                                                                    |
| `course_group_teacher_assigned`       | `audit.shared_admin_action` (nastavnik dodijeljen skupini kolegija administratorom, kroz rutu koju dijeli s nastavnikom ili mentorom, ARH-S9d; samo u drugoj inačici stranice, kao `roster_import_confirmed`)                                                                                                        |
| `mentor_substitution_ended`           | `audit.shared_admin_action` (završena zamjena mentora administratorom, kroz rutu koju dijeli s nastavnikom ili mentorom, ARH-S9d; samo u drugoj inačici stranice, kao `roster_import_confirmed`)                                                                                                                     |
| `course_setting_changed`              | `audit.shared_admin_action` (promijenjena postavka kolegija administratorom, kroz rutu koju dijeli s nastavnikom ili mentorom, ARH-S9d; samo u drugoj inačici stranice, kao `roster_import_confirmed`)                                                                                                               |

Dnevnik nije nova pohrana: čita tragove koje radnje već ostavljaju, pa se unos ne može izmijeniti ni obrisati kroz njega, a vidljive su i radnje od prije ove migracije. Bilježi se samo radnja koja je stupila na snagu, pa je `outcome` uvijek `completed`; odbijeni pokušaj se poništava i ne ostavlja redak (operaterska putanja ima vlastiti zapis odbijanja).

## 3. Uloga `network_engineer` (OA-1)

Što mrežni inženjer smije na poslužitelju, prema tablici prava v2 (`docs/account-permissions.md`) i ovom zadatku:

| Što                                      | Kako                                                                                                                               |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| uloga u sesiji                           | `profile.me.get` vraća `network_engineer` za aktivno imenovanje (postojeće); WEB prema tome otvara zaslon operatera                |
| mjerila pilota                           | `ops.pilot-metrics.get`: operaterska putanja, korak 8 pušta samo račun s popisa operatera s potvrđenim drugim faktorom (postojeće) |
| stanje sustava                           | `platform.status.get`: javno (postojeće)                                                                                           |
| tehničke prijave problema svoje ustanove | `support.problem-reports.get` i `support.problem-report-status.post` (novo, odjeljak 1)                                            |
| radovi, sadržaj, identiteti studenata    | ništa: nema ćeliju ni RPC (C-23; tablica prava `read_students_work` = `none`); prijava ne nosi pošiljatelja                        |
| dnevnik radnji administratora            | ne (403); čita ga samo potvrđeni administrator                                                                                     |

Ulogu ne može sam sebi dodijeliti: imenuje je i opoziva samo potvrđeni administrator iste ustanove (`identity.appoint_network_engineer`, `db/main/tests/133-network-engineer-appointment.sql`). pgTAP `232-problem-report-routing.sql` provjerava i da opozvani mrežni inženjer više ne čita prijave.

## 4. Testovi

- pgTAP: `db/main/tests/232-problem-report-routing.sql` (usmjeravanje, stanje, trag koji se samo dopisuje, 403/404/422/401), `233-admin-action-log.sql` (izvori, uloge, bez identifikatora i teksta, druga ustanova), retci u `030-institution-access-matrix.sql`; katalog u `122` i `130` prati nove funkcije.
- Vektori: `support.problem-reports.get`, `support.problem-report-status.post`, `institution.admin-actions.get`, dva nova u `support.problem-reports.post`.
- Integracija nad bazom: `server/http/problem-report-inbox/problem-report-inbox.pg.integration.test.ts`; stari kolačić nakon odjave: `tests/db/logout-old-cookie.integration.test.ts`.
- Lažni poslužitelj: `packages/test-fakes/dev-server/support-inbox-routes.ts` (izmišljene prijave i dnevnik; lažni račun `operater` je mrežni inženjer: čita tehničke prijave, a promjena stanja je 403, kao na pravom poslužitelju). Test: `packages/test-fakes/dev-server/support-inbox.test.ts`.

## 5. Otvoreno

- OP-PRAVA-PRIJAVE-UGOVOR (usklađeno): `summary` ruta `support.problem-reports.get` i `support.problem-report-status.post` ostaje nepromijenjen, jer `contracts:breaking` svaku izmjenu `summary` broji prijelomnom. Novo ponašanje (tehnička prijava stiže i potvrđenom administratoru kao `institution_admin`; mrežni inženjer samo čita; 403 za račun čija je jedina čitateljska uloga mrežni inženjer i za prijavu koja stiže samo kao `network_engineer`) nosi `description` obiju ruta u `openapi/v1.json`, koji alat preskače. Oblik odgovora se ne mijenja.
- Student ne vidi stanje svoje prijave (O-8); ovaj zadatak to ne traži.
- Ruta za tehničke prijave ne prolazi korak 8 (drugi faktor) jer nije pod `/api/v1/ops`; mrežni inženjer je čita sesijom AAI@EduHr. Treba li i ovdje drugi faktor, odlučuje vlasnik.
- `app.pilot_metrics()` u bazi pušta svaku živu sesiju i oslanja se na korak 8; uže vezanje na imenovanje mrežnog inženjera bi isključilo operatera koji nije mrežni inženjer ustanove, pa je ostavljeno vlasniku.
- Rokovi čuvanja traga stanja prijava i dnevnika: **nije određen; određuje ga fakultet** (odluka 5 od 23. 11.).
