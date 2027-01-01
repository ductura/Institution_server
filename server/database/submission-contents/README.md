# submission-contents

Port za elemente predaje (TEH-54): slike iz teksta, crteži i istraživački prilozi s verzijom i otiskom, kako ih je baza zamrznula u trenutku predaje (migracija `20270101001000`).

- `read` čita student zadatka (`app.my_submission_contents`), i svoje povučene predaje. Za rad tima čitaju ga trenutačni članovi.
- `readAsTeacher` čita onaj tko smije čitati rad (`app.teacher_submission_contents`), bez povučenih predaja. Dok su imena skrivena, nazivi datoteka su `null`; otisci i verzije ostaju.
- `contents: null` znači da se elementi te predaje ne znaju. To nije isto što i prazan popis.
- `listSha256` računa `submissionContentsSha256` (`server/domain/submission-contents`) pri čitanju; baza ga ne sprema.
- Svi ostali dobivaju `not_found`, kao i za zadatak koji ne postoji (C-23).

Pristup i zamrzavanje provjerava `db/main/tests/567-submission-contents.sql`, a rute s portom `server/http/submission-contents/submission-contents.pg.integration.test.ts`.
