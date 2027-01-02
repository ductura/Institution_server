# server/import

Uvoz datoteka u rad prema [Karti servera](../../docs/server-map.md).

## Što radi

Čita primljenu datoteku i od nje gradi pregled uvoza: dokument Ducture (shema v2), tragove i manifest `ductus-import-manifest-v1` s tri hasha (SRV-1803, plan M8.2; ugovor [import-contract](../../docs/adr/import-contract.md)). Čitači: DOCX (`docx/`), PDF (`pdf/`) i ODT (`odt/`, ADR [manifest uvoza v2](../../docs/adr/import-manifest-v2.md); manifest v2 i ruta za ODT čekaju korak 1 ADR-a). DOCX se čita i u dokument v4 s fusnotama, tablicama, formulama (Word jednadžba OMML postaje LaTeX: `omml-to-tex.ts`, FORM-OMML-UVOZ-SRV; u retku atom `inlineFormula`, odlomak jednadžbe čvor `formula`; u naslovu, ćeliji, fusnoti ili iznad granice čvora ostaje LaTeX kao tekst i broji se kao `equation`) i popisom izostavljenog, uz manifest `ductus-import-manifest-v2` (`prepareDocxImportV4`, ruta `.../imports/preview`, ADR §5). Markdown (`markdown/`, unified, remark-parse, remark-gfm i remark-math, MIT) i LaTeX (`tex/`, unified-latex, MIT; bez Pandoca) čitaju se u dokument v4 (`readMarkdown`, `readTex`): naslovi, popisi, formule, tablice, slike (samo mjesto, sadržaj slike nije u datoteci pa se broji kao izostavljen), fusnote i navodi. Zajednička pravila su u `text/`. Ruta i manifest za te formate još ne postoje: traže odluku o ugovoru. Čitač se bira po sadržaju (`importFormatOf`), nikad po nazivu. Ništa iz datoteke se ne pokreće, ne otvara ni ne dohvaća.

`svg/` (SLIKA-SVG-SRV): `sanitizeSvg` čita učitanu SVG sliku istim strogim XML čitačem kao DOCX (DTD i entiteti se nikad ne proširuju; dopušten je i odbačen samo javni SVG 1.0/1.1 DOCTYPE bez unutarnjeg podskupa) i ponovno je piše s popisa dopuštenog: samo elementi crteža i prezentacijski atributi. Odbacuju se `script`, `foreignObject`, `image`, `style`, animacije, atributi događaja, svaka poveznica koja nije `#id` iste datoteke, svaki CSS `url()` osim `url(#id)`, svaka funkcija osim boje i transformacije (`rgb`, `rgba`, `hsl`, `hsla`, `matrix`, `translate`, `scale`, `rotate`, `skewX`, `skewY`; npr. `image-set()` nosi adresu u nizu), navodnici izvan `font-family`, CSS escapeovi, komentari, metapodaci i elementi drugih imenskih prostora (npr. podaci uređivača s imenom autora). Granice: `SVG_MAX_BYTES` (512 KiB) prije i poslije, 10 000 elemenata, dubina 64, 64 atributa po elementu, najviše 256 `use` koji ne smiju pokazivati na element s `use`. `pattern` se odbacuje (broj pločica ovisi o geometriji), a ono što bi čitač nacrtao, kad se svaka referenca (`use`, `url(#id)` u fill, stroke, clip-path, mask ili markeru po vrhu (vrhovi puta procjenjuju se odozgo: jedan po broju i jedan po slovu naredbe, jer `h`/`v` imaju jedan broj, a `z` nijedan; u `points` jedan po paru brojeva), `href` gradijenta) broji cijenom onoga što imenuje, smije biti najviše `SVG_MAX_DRAWN` (100 000) elemenata; ciklus referenci ili lanac dublji od 256 odbija datoteku. Svaki korak je linearan u veličini ulaza (bez regexa s dva ponavljanja koja se natječu za iste znakove), pa ni najgori ulaz od 512 KiB ne drži poslužitelj. Odgovor broji uklonjene dijelove (`removedParts`); ponovna sanitizacija izlaza daje iste bajtove.

## Tko ga zove

`http` (rute `POST /api/v1/works/{documentId}/imports`, `.../imports/preview` i `.../imports/{importId}/confirm`, `server/http/import`).

## Koje podatke dira

Samo bajtove koje je ruta primila, u memoriji. Ne piše bazu ni pohranu; zapis uvoza (`collaboration.import_event`) piše `server/database/import` kroz RPC.

## Što izvozi

`readFileFacts` (PROC-META-SRV: tehničke činjenice koje DOCX ili ODT sam navodi, zatvoren zapis bez imena osoba, e-mailova, naziva datoteke i vrijednosti rsid; [ugovor](../../docs/contracts/import-file-facts-v1.md)), `readOdt` (čitanje ODT-a u dokument v2 i tragove), `importFormatOf` (izbor čitača po sadržaju), `readDocx` (čitanje DOCX-a u dokument v2 i tragove ili kod odbijanja iz ugovora) `prepareDocxImport` (pregled s manifestom, hashovima i normaliziranim nazivom datoteke) te `readDocxV4` i `prepareDocxImportV4` (isto u dokument v4, s popisom izostavljenog i manifestom v2). Čitači normaliziraju tekst samo kroz `nfcOf` i `bounded` iz `server/domain/text`; tekst iznad granice odbija cijeli uvoz kao `CONTENT_TOO_LARGE`, ništa se ne reže. Iz `request-ids/` (ARH-S9b): `requestIds` i `seededUuid` (isti ključ zahtjeva daje isti id uvoza i iste id-jeve čvorova, pa ponovljen zahtjev daje isti manifest). Iz `size-limits/` (UVOZ-VECI-PROJEKTNI-SRV): `resolveImportSizeLimit` i `checkImportSize` (granica uvoza dokumenta i slike po fakultetu i vrsti rada, nikad iznad gornje granice ugovora i baze; vrijednost iznad nje ostaje zapisana kao `capped`, bez tihog rezanja) te `readImportSizeSetting` (stroga provjera datoteke `config/faculties/<slug>/import-limits.json`, formata `ductura-faculty-import-limits-v1`).

## Što ne smije uvoziti

Smije samo `domain` i `contracts` (karta §2) te pakete `fflate` (raspakiravanje) te `unified`, `remark-*` i `@unified-latex/*` (čitanje Markdowna i LaTeXa). Ne uvozi `database`, `http` ni vanjske priključke.

## Paket Studija v1

Čitač u `studio-reader.ts` je TypeScript izvedba [referentnog čitača](https://github.com/ductura/studio/blob/57dccee1397ace2756b16c80150b0d7ae0a7110c/src/js/paket12.js). Primjenjuje ista pravila za ZIP, otiske i stabilne oznake blokova, uz uži profil za studentski uvoz. `studio.ts` odbija povijest s dodatnim sadržajem i staru povijest teksta bez veze s odabranim poglavljem. U bazu idu samo oznake, vremena i otisci. Prilog slike prolazi zaseban postupak za privitke.

## Granice i pohranjeni paketi (TEH-151)

- Čitanje jedne datoteke (DOCX, ODT, činjenice o datoteci) smije napraviti najviše `XML_MAX_ELEMENTS` (1 000 000) XML elemenata u svim dijelovima zajedno; više je `CONTENT_TOO_LARGE`.
- `package-check/` provjerava ZIP, DOCX, XLSX, PPTX i ODS koje poslužitelj samo čuva (istraživački prilozi, materijali tjednog plana): vrsta prema sadržaju, najviše 10 000 stavki, 512 MiB i omjer 200 prema veličinama iz popisa paketa. Ništa ne raspakira, pa lažno upisanu veličinu ne otkriva.
- Datoteka odbijena zbog veličine (`isTooLarge`) je 413 `body_too_large`, a zbog sadržaja ostaje 422.
