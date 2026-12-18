# Česta pitanja mentoru (baza)

Port `createCourseMentorFaqPort` nad funkcijama migracije `*_course_mentor_faq.sql` (IDE-F4-SRV-MENTOR-ZBIRKA, ideja 15; shema u BLOK-u Ductus#2074 c.7854274313, migraciju radi Poslužitelj): `institution.post_course_mentor_faq`, `update_course_mentor_faq`, `remove_course_mentor_faq`, `teacher_course_mentor_faq` i `student_course_mentor_faq`.

- Zbirku piše nastavnički tim kolegija (otvoreni nositelj ili nastavnik samog kolegija), a čitaju je otvoreni studenti kolegija uz odlomak. Odnos odlučuje baza (C-23); odbijanja su ishodi: ZD401 `unauthorized`, ZD403 `forbidden`, ZD404 `not_found`, ZD422 `invalid_input` (neispravan tekst ili granica od 200 unosa).
- Tekst je nastavnikov: uz unos se ne sprema ništa iz studentovog rada ni komentara.
- Nakon upisa ili izmjene port u istoj transakciji čita unos natrag. Uklonjen unos se više ne čita.
- Student čita pitanje, odgovor i vrijeme izmjene, bez autora i vremena pisanja.
- Neispravan ID kolegija ili unosa je `not_found` prije baze.
