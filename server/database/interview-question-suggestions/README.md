# server/database/interview-question-suggestions

Port baze za prijedlog pitanja za razgovor o radu (PROC-RAZGOVOR-SRV, ruta `work.interview-question-suggestions.post`, ugovor `docs/contracts/interview-question-suggestions-v1.md`).

- `begin(token, documentId)`: `assistant.begin_interview_suggestion` (migracija 20261221770000). Nastavnik ili mentor rada (inače `not_found`), objavljena konfiguracija troška ustanove (inače `ai_disabled`), dnevni broj zahtjeva i četiri postojeća brojača granica (inače `budget_exceeded`). Odbijanje ne piše redak.
- `submittedText(token, documentId)`: tekst žive predaje preko postojećih RPC-ova rute `teacher.work.submitted-version.get` (`app.teacher_work_get`, `app.assignment_submissions`, `collaboration.read_live_state`, koji upisuje redak dnevnika pristupa površine `submitted_text`). Rad bez predaje je `not_submitted`. Ništa iz evidencije procesa pisanja se ne čita.
- `finish(token, requestId, sent, actualMicro)`: `assistant.finish_interview_suggestion`. Neposlan zahtjev oslobađa rezervaciju, poslan se svodi na prijavljeni iznos ili, bez njega, na cijelu rezervaciju.

ZD401 je `unauthenticated`, ZD403 `not_found`, sve ostalo `unavailable`.
