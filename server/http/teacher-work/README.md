# server/http/teacher-work

HTTP adapter za čitanje rada kod nastavnika.

- `teacher.work.get`: `GET /api/v1/teacher/works/{documentId}` (SRV-2003). Sesija odlučuje tko pita, a RPC odlučuje smije li čitati taj rad. Student, drugi nastavnik, nepoznat i neispravan id čitaju isti 404.
- `teacher.work-citation-style.get` (ARH-E5): `GET /api/v1/teacher/works/{documentId}/citation-style` vraća samo `{citationStyle}`, stil koji vrijedi za taj rad (`app.work_citation_style`): isti koji čita student, dakle trenutačna postavka ustanove. Ne vraća ni studenta ni vrijeme predaje, pa ni na anonimnom zadatku ne otkriva čiji je rad. Rad bez odnosa, nepoznat i neispravan id čitaju isti 404.
- `teacher.work-citation-style-second.get` (ARH-E5, D-332): `GET /api/v1/teacher/works/{documentId}/citation-style/v2` vraća isti oblik uz isti pristup, ali stil rada (`app.work_submitted_citation_style`): za predani rad onaj koji je vrijedio u trenutku predaje, inače trenutačna postavka ustanove. Isti koji studentu daje `format-rules/v3`.
- `teacher.work-submission-citation-styles.get` (ARH-E5, D-332): `GET /api/v1/teacher/works/{documentId}/submissions/citation-styles` vraća `{submissions: [{submissionId, citationStyle}]}`: stil svake predaje rada u trenutku te predaje, i povučene i vraćene na doradu, od najstarije (`app.work_submission_citation_styles`). Pristup je isti; rad bez predaje daje prazan popis. Dok su imena skrivena, ruta prima i vraća oznake; vrijeme predaje ne vraća nikad.
