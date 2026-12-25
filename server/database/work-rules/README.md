# Pravila rada

Port izbora pravila za rad studenta (SRV-PRAVILA-FAKULTETA; migracija `20261223200000_work_rules_choice.sql`; ED-PRAVILA-FAKULTETA, Daniel 9. 12. 2026.).

`createWorkRules(withActor)` daje dva poziva, svaki u jednoj transakciji kroz RPC, nikad izravno u tablicu:

- `read(token, assignmentId)`: izbor vlastitog rada; `unit` dok ništa nije spremljeno;
- `save(token, assignmentId, { mode, profileId })`: student rada sprema ili mijenja izbor: `unit` (pravila vlastite sastavnice), `other` (pravila drugog Lekta profila, `profileId` iz kataloga) ili `free` (bez pravila fakulteta).

Izbor sprema i mijenja samo student rada (C-23); nastavnik nema poziv, pa ga ne može postaviti ni zaključati. `profileId` se provjerava katalogom (`lektaProfileOf`) prije baze. Ishodi su vrijednosti, ne iznimke: ZD401 `unauthorized`, ZD403 `not_found`, ZD422 `invalid_input`; sve ostalo se baca. Izbor čita i `readFacultyFormat` (`../settings/faculty-format.ts`), pa `student.assignment-format-rules.get` slijedi spremljeni izbor. Ovlasti u bazi: `db/main/tests/346-work-rules-choice.sql`; testovi porta: `work-rules.test.ts`.

Koja pravila rad stvarno slijedi odlučuje samo baza (`institution.work_rules_of`), a svi čitatelji pitaju nju: `app.my_work_rules` (student), naslovnica, izvoz i zapis predaje. U timskom radu vrijedi izbor nositelja dokumenta; drugi član ga čita, a pokušaj izmjene je ZD403; `mayChoose` mu to kaže unaprijed. Nastavnik ne dobiva izvor ni razlog.
