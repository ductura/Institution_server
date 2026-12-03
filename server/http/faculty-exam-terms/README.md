# server/http/faculty-exam-terms

HTTP rute ispitnih rokova fakulteta (SRV-ED-ROK-FAKULTETA): `institution.faculty-exam-terms.get`, `.post` i `.delete` nad `server/database/faculty-exam-terms`. Administrator ustanove unosi rokove koje fakultet objavljuje na svojim stranicama (dan, naziv, poveznica na izvor) i povlači pogrešne; poslužitelj poveznicu nikad ne otvara. Montira ih `server/server.ts`.

Studentov najbliži rok ide kroz `student-work.works.get` (polje `facultyExamTerm`).
