# dictation

`POST /api/v1/works/{documentId}/dictation` (`work.dictation.post`; DIKTAT-GOVOR-SRV, Ductus#2077). Tanki HTTP rub nad `server/dictation`: sesija, zastavica, pravo pisanja u rad, granice po osobi, tijelo i zvuk iz bajtova, zatim prepoznavanje i tekst u odgovoru. Pravo pisanja je odgovor baze na novu izmjenu rada (`app.evidence_commit_context`, isto što pita `evidence.commit.post`), pa nema nove funkcije ni migracije. Zvuk i tekst postoje samo u memoriji zahtjeva. Ugovor: `docs/contracts/dictation-v1.md`.

`limits.ts`: odsječci po osobi u minuti i istodobno te istodobna prepoznavanja cijelog procesa. Broji ih zajednički `createPersonLimits` iz `server/traffic/person-limits.ts`, u memoriji jednog procesa.
