# Stranica kolegija (baza)

Port `createCoursePagePort` nad funkcijom `institution.course_page` (migracija 20261221720000, KOL-SRV-MODEL, Ductus#2064).

- Tablice: `institution.course_profile` (ECTS, semestar, obvezni/izborni, ime nositelja, poveznice, izvor i vrijeme preuzimanja), `institution.course_teaching_hours` (sati po obliku nastave, otvoren popis), `institution.course_assessment` s `course_assessment_element` i `course_grade_band` (pravila polaganja). Svako polje koje izvor ne navodi je `null`; nijedan stupac nema zadanu vrijednost.
- Tko smije čitati odlučuje baza iz odnosa (C-23): upisani student, nositelj ili član nastavnog tima kolegija vlastite ustanove (s potvrđenom ulogom nastavnika). Ovaj port služi studentskoj stranici, pa čita samo odnos `student`; nastavnik dobiva isti `not_found`.
- Zadaci studenta u kolegiju su retci `MY_ASSIGNMENTS_SQL` (`student.my-assignments.get`) tog kolegija, u istoj transakciji.
- Pisanja ovdje nema: unos pravila je KOL-SRV-PRAVILA.
