# Port naslovnice vlastitog rada (ED-POCETNI-PAPIR-SRV)

`createAssignmentTitlePage(withActor).read(token, assignmentId)` čita `app.read_assignment_title_page` (migracija `20261225530000`): vrijednosti naslovnice i Lekta profil koji vrijedi za rad. Je li naslovnica obvezna, računa `titlePageRequiredBy(profileId)` iz Lekta paketa: samo potvrđeno pravilo obveznih dijelova (`required-sections`) čiji popis ima stavku koja počinje s „naslov”. Bez profila, paketa ili takvog pravila je `false`.

Odbijanja su ishodi: ZD401 `unauthorized`, ZD403 `not_found`, ZD422 `invalid_input`. Redak izvan očekivanog oblika baca iznimku.

Test: `assignment-title-page.test.ts`.
