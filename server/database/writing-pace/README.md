# Tempo pisanja (baza)

`createWritingPaceReader(withActor)` je port baze za tempo pisanja studenta na jednom zadatku (SRV-TEMPO-PISANJA-RUTA, Ductus#2071), nad funkcijom `institution.student_writing_pace` i pomoćnom `app.student_own_work_pace_points` (migracija 20261222240000).

- Baza daje opseg (`word_min`, `word_max` trenutačne verzije), studentov rok (`institution.effective_due_at`, s produljenjem), današnji dan (Europe/Zagreb) i, samo za studentov vlastiti rad (ili zajednički dokument njegova sadašnjeg tima), verzije koje završavaju svaki od zadnjih 30 dana (i zadnju prije toga).
- Tijela verzija port čita kroz postojeće vlasničko čitanje kontrolnih točaka (`app.read_replay_checkpoints`) i iz njih vraća samo broj riječi (`documentWordCount`). Tekst rada ne izlazi iz ove datoteke.
- Cilj je `word_min`, inače `word_max`; bez raspona je `no_scope`. N riječi dnevno i povijest računa domena `server/domain/writing-pace`.
- Pristup iz odnosa (C-23): samo otvoreno studentsko članstvo kolegija zadatka. Nastavnik, drugi kolegij, druga ustanova i nepoznat zadatak su isti `not_found`.

PgTAP: `db/main/tests/343-writing-pace.sql` i redci u `030-institution-access-matrix.sql`.
