# Objave kolegija (baza)

Port `createCourseAnnouncementsPort` nad funkcijama migracije 20261222000000 (NF-N-OBJAVA-SRV, Ductus#2064): `institution.post_course_announcement`, `teacher_course_announcements` i `student_course_announcements`.

- Objavu piše nastavnik cijelom kolegiju (otvoreni nositelj ili nastavnik samog kolegija) ili jednoj seminarskoj grupi (i nastavnik te grupe). Odnos odlučuje baza (C-23); odbijanja su ishodi: ZD401 `unauthorized`, ZD403 `forbidden`, ZD404 `not_found`, ZD422 `invalid_input` (loš unos, ispravak tuđe publike ili dosegnuta granica od 50 objava na dan).
- Objava je samo dodavanje: ispravak je nova objava koja navodi onu koju ispravlja (`correctsId`). Nakon upisa port u istoj transakciji čita upisani redak natrag.
- Čitanje služi jednu stranu: nastavnički tim čita sve objave kolegija, otvoreni student objave cijelom kolegiju i vlastitoj grupi. Svatko drugi, nepoznat kolegij i nepoznat kursor dobivaju `not_found`.
- Stranica ima 50 objava; baza daje najviše 51, a 51. samo javlja da ih ima još (`nextBefore` je id 50.).
