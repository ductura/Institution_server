# work-similarity

Port provjere podudarnosti (PODUDARNOST-SRV, D-260). `createSimilarityWorkReader(withActor)` u jednoj transakciji, bez novih prava i bez migracije, daje najnoviju inačicu rada i odnos osobe koja pita:

- `app.origin_work_access`: vlasnik rada ili nastavnik; bez odnosa je `not_found` (C-23);
- `app.read_work_export`: tekst najnovije inačice, odrezan na predanoj, uz redak nastavnikova čitanja u `audit.access_log`.

Nastavnik dobiva tekst samo kad je predan; inače je odgovor `not_submitted`, bez teksta. Stvarni id rada ide samo servisu, nikad u odgovor. Test: `work-similarity.test.ts`.

`createSimilarityExclusions(withActor)` (`exclusions.ts`, PODUDARNOST-IZUZIMANJE-SRV) čita i piše izuzimanja izvora kroz `app.similarity_exclusions`, `app.exclude_similarity_source` i `app.restore_similarity_source`. Tko smije što odlučuje baza; test je `db/main/tests/521-similarity-exclusion.sql`.

`createSimilaritySettings(withActor)` (`settings.ts`) čita i sprema postavke provjere za zadatak kroz `app.assignment_similarity_settings` i `app.set_assignment_similarity_settings`, a postavke koje vrijede za rad daje `app.work_similarity_settings`. Test je `db/main/tests/534-assignment-similarity-settings.sql`.
