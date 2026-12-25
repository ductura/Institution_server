# server/database/interview-question-suggestions

Port baze za prijedlog pitanja za razgovor o radu (PROC-RAZGOVOR-SRV, ruta `work.interview-question-suggestions.post`, ugovor `docs/contracts/interview-question-suggestions-v1.md`).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- `begin(token, documentId, providerId)`: `assistant.begin_interview_suggestion(text, text)` (migracija 20261221770000, pružatelj od 20261222140000). Nastavnik ili mentor rada (inače `not_found`), pružatelj konfiguracije poslužitelja (`null` je `ai_disabled`, P6), objavljena konfiguracija troška ustanove (inače `ai_disabled`), dnevni broj zahtjeva i četiri postojeća brojača granica (inače `budget_exceeded`). Odbijanje ne piše redak. Redak imenuje pružatelja, pa mjesečna potrošnja ustanove (`app.institution_usage`, NF-O-POTROSNJA-SRV) trošak prijedloga pribraja tom pružatelju.
- `submittedText(token, documentId)`: tekst žive predaje preko postojećih RPC-ova rute `teacher.work.submitted-version.get` (`app.teacher_work_get`, `app.assignment_submissions`, `collaboration.read_live_state`, koji upisuje redak dnevnika pristupa površine `submitted_text`). Rad bez predaje je `not_submitted`. Ništa iz evidencije procesa pisanja se ne čita.
- `finish(token, requestId, sent, actualMicro)`: `assistant.finish_interview_suggestion`. Neposlan zahtjev oslobađa rezervaciju, poslan se svodi na prijavljeni iznos ili, bez njega, na cijelu rezervaciju.

ZD401 je `unauthenticated`, ZD403 `not_found`, sve ostalo `unavailable`.
