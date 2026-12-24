# server/http/teacher-submission-versions

Rute za predane verzije rada (SRV-PREDANO-7, Ductus#2071 c.7667436658): tekst ranije predane verzije za nastavnika tog rada i napredak čitanja nastavnika po verziji.

- `GET /api/v1/teacher/works/{documentId}/submission-versions/{revision}` vraća `{revision, round, current, document}`: kanonski tekst revizije koju je student predao i nije povukao (živa predaja ili ranija runda vraćena na doradu). `round` je pokušaj te predaje, `current` je `true` za živu predaju. Slajdovi uz to nose `documentKind` i `workKind`, tablica samo `workKind`, a tekst nijedno. Verziju nastavnik bira iz `teacher.submission-history.get`, a dok su imena zadatka skrivena iz `teacher.submission-history-second.get` ili `teacher.submission-history-third.get`. Čitanje upisuje redak u dnevnik pristupa (`replay`, kao svako nastavnikovo čitanje spremljene verzije).
- `GET` i `PUT .../submission-versions/{revision}/reading-progress` su napredak čitanja iz SRV-PREDANO-3 (`teacher.reading-progress.*`) vezan i uz verziju: isto tijelo `{chapters: [{nodeId, readAt}]}`, najviše 500 poglavlja, ponavljanje je 422, prazan popis briše. Druga verzija i napredak rada se ne mijenjaju. Ne dira dokument, hash lanac ni dnevnik pristupa.
- Nepredana, povučena ili nepostojeća revizija, student rada, drugi nastavnik (za napredak), nastavnik drugog kolegija, nepoznat rad i nevaljan ID dobivaju isti 404; nevaljana revizija 422; nevaljana sesija 401.
- `teacher.work.submitted-version.get` ostaje nepromijenjen i i dalje vraća samo živu predaju.
