# server/database/faculty-exam-term-proposals

Port baze prijedloga ispitnih rokova (SRV-ROK-PRIJEDLOZI, migracija `20261221600000_rok_prijedlozi.sql`). Rokovi se skupljaju automatski (alat izvan poslužitelja piše dokument `ductura-local-calendar-proposal/1`), a administrator ih potvrđuje jednim klikom.

- `list(token)`: prijedlozi na čekanju u ustanovi iz sesije (`institution.faculty_exam_term_proposals`); samo potvrđeni administrator.
- `load(token, tool, terms)`: administrator učitava prijedloge svog fakulteta (`institution.load_faculty_exam_term_proposals`), sve ili ništa; isti sadržaj (polja v2, izvor i njegov SHA-256) ne dodaje ništa, promijenjen zamjenjuje prijedlog na čekanju istog dana i naziva.
- `confirm(token, proposalId)`: prijedlog postaje rok kroz `institution.add_faculty_exam_term_v2` (`institution.confirm_faculty_exam_term_proposal`); isti rok koji već stoji se veže, drukčiji je `conflict` i nikad se ne prepisuje.
- `reject(token, proposalId)`: administrator odbacuje prijedlog (`institution.reject_faculty_exam_term_proposal`).

Provjere su iste kao provjere tablice, pa neispravan ulaz ne ide u bazu. Iznimka je neispravan `proposalId`: ide u bazu kao nil UUID, koji nijedan prijedlog nema, pa se uloga provjerava prvo (403), a tek onda 404. ZD401, ZD403, ZD404, ZD409 i ZD422 su ishodi; sve drugo i redak izvan oblika bacaju. Poslužitelj ništa ne dohvaća izvana.
