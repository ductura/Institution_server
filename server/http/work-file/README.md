# server/http/work-file

## Što radi

`GET /api/v1/works/{documentId}/submitted-files/{fileHash}` (`work.submitted-file.get`, R-94): preglednik izračuna SHA-256 datoteke koju čitatelj ima pred sobom i pita je li to predani rad. Odgovor je revizija predaje koju datoteka prikazuje. Datoteka se nikad ne šalje.

Poznati su PDF-ovi koje je poslužitelj izdao iz predaje i njezina izvorna datoteka. Druga datoteka i povučena predaja su 404 s poljem `reason: "other_file"`, ali samo za pozivatelja koji smije čitati rad. Bez prava, za nepostojeći rad i za neispravan ID odgovor je 404 bez tog polja, pa ne otkriva postoji li rad (C-23). Neispravan otisak je 422.

## Tko ga zove

`server/server.ts` montira rutu; poziva je prikaz karte uz predanu datoteku.

## Koje podatke dira

Čita kroz sesiju pozivatelja `app.submitted_file_revision`. Ništa ne zapisuje.

## Što izvozi

`createWorkFileRoutesFor`.

## Što ne smije uvoziti

Upotrebljava javna sučelja područja iz [Karte servera](../../../docs/server-map.md).
