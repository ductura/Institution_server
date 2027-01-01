# review-flags

Port činjenica za zastavice „za pregled” (IDE-F3-SRV-ZASTAVICE-PRAGOVI, Ductus#2074). `createReviewFlagsReader(withActor)` u jednoj transakciji, bez novih prava, čita postojećim čitačima rada (svi `STABLE`, bez retka u `audit.access_log`):

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- `app.origin_work_access`: tko je pozivatelj radu; vlasnik rada dobiva `not_found` (ruta je nastavnikova), odbijen rad također (C-23);
- `app.work_analytics_shown`: je li ih nastavnik isključio za kolegij (EF-217); isključene daju `not_found`;
- `app.work_origin_composition_v2`: udio `pasted_unknown` i broj zabilježenih promjena;
- `app.input_rhythm_read`: medijan razmaka ritma unosa (prazno dok je ritam isključen);
- `app.work_origin_threshold_status_v2`: prag fakulteta za `pasted_unknown`;
- `app.review_flag_class_facts`: iste brojke za razred, redak po studentu zadatka čiji rad pozivatelj smije čitati, za prosjek razreda.

Član razreda čiji rad čitači odbiju (ZD403/ZD404) izostavlja se u samoj funkciji `app.review_flag_class_facts`, koja za svaki rad pita iste čitače; `withActor` propušta samo upite, pa se blok `DO` i SAVEPOINT ne mogu poslati. Iz baze izlaze samo brojevi po studentu, nikad tekst; brojevi razreda ne napuštaju poslužitelj. Redak koji port ne može potvrditi daje `unavailable`. Testovi: `review-flags.test.ts`, kroz pravi `createWithActor` i rutu `tests/db/review-flags.integration.test.ts`, prava funkcije `db/main/tests/428-review-flag-class-facts.sql`.
