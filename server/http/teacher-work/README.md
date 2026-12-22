# server/http/teacher-work

HTTP adapter za čitanje rada kod nastavnika.

- `teacher.work.get`: `GET /api/v1/teacher/works/{documentId}` (SRV-2003). Sesija odlučuje tko pita, a RPC odlučuje smije li čitati taj rad. Student, drugi nastavnik, nepoznat i neispravan id čitaju isti 404.
- `teacher.work-citation-style.get` (ARH-E5): `GET /api/v1/teacher/works/{documentId}/citation-style` vraća samo `{citationStyle}`, stil koji vrijedi za taj rad (`app.work_citation_style`): isti koji čita student, dakle trenutačna postavka ustanove. Ne vraća ni studenta ni vrijeme predaje, pa ni na anonimnom zadatku ne otkriva čiji je rad. Rad bez odnosa, nepoznat i neispravan id čitaju isti 404.
