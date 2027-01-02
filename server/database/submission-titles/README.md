# submission-titles

Port za naslov zadatka i naslov rada kakvi su bili u trenutku predaje (migracija `20270102240000`), za PDF potvrde predaje.

- `titlesOf` daje naslove jedne predaje: studentu zadatka njegove (`app.my_submission_titles`), a uz `studentId` onome tko smije čitati rad (`app.teacher_submission_titles`), bez povučenih predaja.
- `workTitle` je `null` kad student radu nije dao naslov i dok su imena skrivena.
- `null` umjesto naslova znači da predaja nema zapisane naslove (starija je od migracije) ili da je pozivatelj ne smije vidjeti (C-23). Istekla sjednica i neuspjelo čitanje bacaju pogrešku, pa je odgovor 503.
- Naslovi nisu u potpisanoj potvrdi i kasnije preimenovanje ih ne mijenja.

Pristup i zamrzavanje provjerava `db/main/tests/601-submission-titles.sql`.
