# server/database/faculty-exam-terms

Port baze ispitnih rokova fakulteta (SRV-ED-ROK-FAKULTETA, migracija `20261221570000_rok_fakulteta.sql`).

- `list(token)`: rokovi koji stoje u ustanovi iz sesije, po danu, nazivu i id-u (`institution.faculty_exam_terms`); samo potvrđeni administrator.
- `add(token, input)`: administrator unosi rok (`institution.add_faculty_exam_term`); isti dan, naziv i izvor vraćaju postojeći rok, isti dan i naziv s drugim izvorom je `conflict`.
- `withdraw(token, termId)`: administrator povlači rok vlastite ustanove (`institution.withdraw_faculty_exam_term`); nepoznat, tuđ, već povučen i neispravan id su isti `not_found`.

Provjere naziva, dana i poveznice iste su kao provjere tablice, pa neispravan ulaz ne ide u bazu. ZD401, ZD403, ZD404, ZD409 i ZD422 su ishodi; sve drugo i redak izvan oblika bacaju. Studentov najbliži rok čita `student-work/works.ts` (`institution.student_nearest_faculty_exam_term`).
