# server/import

Uvoz datoteka u rad prema [Karti servera](../../docs/server-map.md).

## Što radi

Čita primljenu datoteku i od nje gradi pregled uvoza: dokument Ducture (shema v2), tragove i manifest `ductus-import-manifest-v1` s tri hasha (SRV-1803, plan M8.2; ugovor [import-contract](../../docs/adr/import-contract.md)). Čitači: DOCX (`docx/`), PDF (`pdf/`) i ODT (`odt/`, ADR [manifest uvoza v2](../../docs/adr/import-manifest-v2.md); manifest v2 i ruta za ODT čekaju korak 1 ADR-a). DOCX se čita i u dokument v4 s fusnotama, tablicama i popisom izostavljenog, uz manifest `ductus-import-manifest-v2` (`prepareDocxImportV4`, ruta `.../imports/preview`, ADR §5). Čitač se bira po sadržaju (`importFormatOf`), nikad po nazivu. Ništa iz datoteke se ne pokreće, ne otvara ni ne dohvaća.

## Tko ga zove

`http` (rute `POST /api/v1/works/{documentId}/imports`, `.../imports/preview` i `.../imports/{importId}/confirm`, `server/http/import`).

## Koje podatke dira

Samo bajtove koje je ruta primila, u memoriji. Ne piše bazu ni pohranu; zapis uvoza (`collaboration.import_event`) piše `server/database/import` kroz RPC.

## Što izvozi

`readFileFacts` (PROC-META-SRV: tehničke činjenice koje DOCX ili ODT sam navodi, zatvoren zapis bez imena osoba, e-mailova, naziva datoteke i vrijednosti rsid; [ugovor](../../docs/contracts/import-file-facts-v1.md)), `readOdt` (čitanje ODT-a u dokument v2 i tragove), `importFormatOf` (izbor čitača po sadržaju), `readDocx` (čitanje DOCX-a u dokument v2 i tragove ili kod odbijanja iz ugovora) `prepareDocxImport` (pregled s manifestom, hashovima i normaliziranim nazivom datoteke) te `readDocxV4` i `prepareDocxImportV4` (isto u dokument v4, s popisom izostavljenog i manifestom v2). Iz `size-limits/` (UVOZ-VECI-PROJEKTNI-SRV): `resolveImportSizeLimit` i `checkImportSize` (granica uvoza dokumenta i slike po fakultetu i vrsti rada, nikad iznad gornje granice ugovora i baze; vrijednost iznad nje ostaje zapisana kao `capped`, bez tihog rezanja), `readImportSizeSetting` (stroga provjera datoteke `config/faculties/<slug>/import-limits.json`, formata `ductura-faculty-import-limits-v1`) i `startChunkedReceive` (jezgra prijema datoteke u dijelovima: najavljena veličina se provjerava prije prvog bajta, svaki dio odmah ide u odredište, SHA-256 se računa usput, u memoriji je samo jedan dio; ruta za to traži novi ugovor i zaseban je korak).

## Što ne smije uvoziti

Smije samo `domain` i `contracts` (karta §2) te paket `fflate` za raspakiravanje. Ne uvozi `database`, `http` ni vanjske priključke.
