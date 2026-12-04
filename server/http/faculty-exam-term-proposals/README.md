# server/http/faculty-exam-term-proposals

HTTP rute prijedloga ispitnih rokova (SRV-ROK-PRIJEDLOZI): `institution.faculty-exam-term-proposals.get`, `.post`, `.confirm.post` i `.reject.post` nad `server/database/faculty-exam-term-proposals`. Administrator ustanove učitava dokument `ductura-local-calendar-proposal/1` s ključem svog fakulteta, oznakom alata i dohvaćenim izvorima (SHA-256, vrijeme dohvata), a zatim svaki prijedlog potvrđuje jednim klikom ili odbacuje. Potvrđen prijedlog je običan rok v2 (`server/http/faculty-exam-terms`). Poslužitelj ništa ne dohvaća i poveznice nikad ne otvara. Montira ih `server/server.ts`.

Ugovor: `docs/contracts/faculty-exam-term-proposals.md`.
