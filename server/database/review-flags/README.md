# review-flags

Port činjenica za zastavice „za pregled” (IDE-F3-SRV-ZASTAVICE-PRAGOVI, Ductus#2074). `createReviewFlagsReader(withActor)` u jednoj transakciji, bez nove migracije i novih prava, čita postojećim čitačima rada (svi `STABLE`, bez retka u `audit.access_log`):

- `app.origin_work_access`: tko je pozivatelj radu; vlasnik rada dobiva `not_found` (ruta je nastavnikova), odbijen rad također (C-23);
- `app.work_origin_composition_v2`: udio `pasted_unknown` i broj zabilježenih promjena;
- `app.input_rhythm_read`: medijan razmaka ritma unosa (prazno dok je ritam isključen);
- `app.work_origin_threshold_status_v2`: prag fakulteta za `pasted_unknown`;
- `app.assignment_works`: radovi zadatka koje pozivatelj smije čitati, jedan po studentu, za prosjek razreda.

Član razreda čiji rad čitači odbiju (ZD403/ZD404) izostavlja se u PL/pgSQL bloku koji sam hvata grešku (withActor odbija SAVEPOINT), kao u `course-aggregate`. Iz baze izlaze samo brojevi po studentu, nikad tekst; brojevi razreda ne napuštaju poslužitelj. Redak koji port ne može potvrditi daje `unavailable`. Testovi: `review-flags.test.ts`.
