# server/http/teacher-submitted-version

## Što radi

`GET /api/v1/teacher/works/{documentId}/submitted-versions/{revision}` (`teacher.work.submitted-version.get`): nastavnik kolegija čita predanu reviziju rada studenta: tekst, slajdove ili tablicu. Vrsta je u `documentKind` i `workKind` kao u `work.version.get`; bez tih polja rad je tekst. Nastavnik kolegija koji nije mentor na `work.version.get` dobiva 404, pa predanu verziju čita ovdje.

Revizija koja nije živa predaja je 404 `not_found` s poljem `reason: "revision_not_submitted"`, ali samo za pozivatelja koji smije čitati rad. Bez prava, za nepostojeći rad i za neispravan ID odgovor je 404 bez polja `reason`, pa ne otkriva postoji li rad (C-23). Novi kod ili status lomio bi v1 (`pnpm contracts:breaking`), kao kod `mentorship.requests.post`.

## Tko ga zove

`server/server.ts` montira rutu; poziva je stranica „Što je student predao”.

## Koje podatke dira

Čita kroz sesiju pozivatelja; tekst provjerava hashom prije izdavanja. Čitanje upisuje redak u dnevnik pristupa.

## Što izvozi

`createTeacherSubmittedVersionRoutesFor`.

## Što ne smije uvoziti

Upotrebljava javna sučelja područja iz [Karte servera](../../../docs/server-map.md).
