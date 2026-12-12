# Prigovori na objavljenu procjenu (baza)

Port `createAssessmentObjections` nad funkcijama migracije 20261223110000 (NF-N-PRIGOVOR-SRV, Ductus#2071): `collaboration.post_assessment_objection`, `student_assessment_objections`, `assessment_objection_window`, `teacher_assessment_objections`, `answer_assessment_objection` i `institution.assessment_objection_trail`.

- Prigovor piše samo student vlasnik ocjenskog rada s objavljenom procjenom, samo na najnoviju objavu i samo u roku fakulteta (`institution_settings.assessment_objection_days`, zadano 8 kalendarskih dana u Zagrebu). Odnos odlučuje baza (C-23).
- Odbijanja su ishodi, nikad iznimke: ZD401 `unauthorized`; ZD403 `not_found` na studentskoj i nastavničkoj strani, a `forbidden` za trag (pozivatelj nije administrator); ZD404 `not_found`; ZD409 `conflict` (objava više nije najnovija, prigovor je otvoren ili je već odgovoren); ZD410 `not_open` (rok je prošao); ZD422 `invalid_input`. Sve drugo se baca.
- Rok (`open`) računa baza svojim satom (`statement_timestamp()`), istim kojim ga provjerava pri upisu.
- Nakon upisa port u istoj transakciji provjerava vraćeni redak (stanje, objava, tekst, kriterij, odlomak); redak koji se ne slaže poništava transakciju.
- Administrator čita samo trag: da je prigovor podnesen i odgovoren, nikad tekst, studenta ni rad. Stranica traga ima 50 događaja; baza daje najviše 51, a 51. samo javlja da ih ima još (`nextBefore` je id 50.).
- Prigovor sam ništa ne mijenja (PRODUCT §11): ni objavu, ni ocjenu, ni predaju, ni dokaze.
