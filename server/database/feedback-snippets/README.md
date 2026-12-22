# Predlošci povratne informacije

> Zastarjelo (ARH-E7, odluka vlasnika 21. 12. 2026.): za nove unose koristi se banka komentara (`server/database/teacher-notes.ts`), koja ima isto neobavezno dijeljenje s kolegijem. Ponašanje je nepromijenjeno i ništa se ne uklanja.

Port nastavnikovih predložaka povratne informacije (POST-SRV-PREDLOSCI-KOMENTARA; migracija `20261223310000_feedback_snippet.sql`; odluka vlasnika 12. 12. 2026.).

`createFeedbackSnippets(withActor)` daje četiri poziva, svaki u jednoj transakciji kroz RPC, nikad izravno u tablicu:

- `list(token)`: vlastiti predlošci i predlošci koje sunastavnici dijele s kolegijem na kojem je pozivatelj nastavnik;
- `create(token, { text, sharedCourseId })`: novi predložak; najviše 200 po osobi i 2000 znakova po predlošku;
- `update(token, id, { text, sharedCourseId })`: vlasnik mijenja tekst i dijeljenje;
- `remove(token, id)`: vlasnik briše predložak.

Predložak je samo tekst i nema stupac koji bi upućivao na studenta, rad ili zadatak. Vlasnik i ustanova dolaze iz sesije. Ishodi su vrijednosti, ne iznimke: ZD401 `unauthorized`; ZD403 `forbidden` za popis i stvaranje, `not_found` za izmjenu i brisanje (tuđe = nepostojeće, C-23); ZD409 `limit_reached`; ZD422 `invalid_input`; sve ostalo se baca. Ovlasti u bazi: `db/main/tests/351-feedback-snippet.sql`; testovi porta: `feedback-snippets.test.ts`.
