# server/database/work-file

## Što radi

Zapisuje SHA-256 PDF-a izdanog iz predanog teksta i po otisku datoteke vraća reviziju predaje koju prikazuje (R-94). Pravo na rad i živu predaju određuje baza.

## Tko ga zove

`server/http/work-file` čita, a `server/http/export` zapisuje nakon izrade PDF-a.

## Koje podatke dira

Zove `app.record_issued_work_file` i `app.submitted_file_revision`; zapis je u `evidence.issued_work_file` i samo se dodaje. Datoteka, njezin tekst i osoba koja ju je preuzela ne spremaju se.

## Što izvozi

`createWorkFiles` i tipove `WorkFiles` i `SubmittedFileOutcome`.

## Što ne smije uvoziti

Upotrebljava javna sučelja područja iz [Karte servera](../../../docs/server-map.md).
