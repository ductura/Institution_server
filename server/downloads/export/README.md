# server/downloads/export

Izvoz rada (DOCX, ODT, `.pptx` slajdova; PDF slijedi) u području [preuzimanja](../README.md). SRV-10D, val 10.

## Što radi

Iz dokumenta v4 (`CanonicalDocumentV4`) izvodi blokove za ispis (`buildExportModel`): brojeve poglavlja, ispisa koda, okvira i formula po redoslijedu pojavljivanja (ugovor v4, §8), naslov iz prvog naslova razine 1. `renderDocx` slaže naslovnicu i blokove u DOCX, uključujući tablice (naslov, zaglavlje, pruge, boje, spajanje ćelija, izvor) i slike (privitak provjeren hashom, obrezivanje, širina, poravnanje, izvor); vodoravna tablica ili slika stoji u vlastitom odjeljku (`landscape`). Formule (`formula`, `inlineFormula`) su prave Word jednadžbe (OMML, `omml.ts`): LaTeX → MathML (Temml, MIT, s mhchem `\ce`) → vlastiti pretvarač u `m:oMath`; razlomci, korijeni, indeksi, sume i integrali, zagrade, matrice, akcenti i tekst postaju Wordovi objekti koje je moguće uređivati. Formula koja se ne može pretvoriti (neispravan LaTeX, dulja od 4000 znakova) ispisuje se kao LaTeX tekst, nikad se ne gubi. Isti ulaz daje iste bajtove (ZIP bez sažimanja, fiksno vrijeme).

Oblik stranice (`PageSetup`) i podaci naslovnice (`ExportCover`) dolaze od pozivatelja iz profila pravila fakulteta, zadatka i prijave; dokument ih ne nosi (ugovor v4, §7). Riječi koje izvoz ispisuje (`ExportLabels`) dolaze iz kataloga poruka, ne iz koda.

`renderOdt` (IZVOZ-ODT-SRV) isti model piše kao OpenDocument Text 1.2 (naslovnica, naslovi, popisi, citati, ispisi koda, okviri, formule, tablice sa spajanjem ćelija, zaglavljem i prugama, slike s obrezivanjem, fusnote kao `text:note`, poveznice, vodoravni odjeljci kao zaseban stil stranice); `renderWorkOdt` smrzava isti izvozni zapis kao DOCX, pa ista verzija daje isti `X-Export-Snapshot-Sha256` u oba oblika. ODT se piše izravno kao ODF XML u istom determinističkom ZIP-u (prvi zapis `mimetype`, nepakiran), bez nove ovisnosti; otvara ga LibreOffice. Ruta je `work.export-odt.get` (`server/http/work-export/odt.ts`), jer bi novi `format` na `work.export.get` lomio ugovor.

`renderSlidesPptx` (SRV-V13-IZVOZ-PPTX) iz zamrznute snimke slajdova (točni JCS bajtovi, `verifySlidesSnapshot`) i bajtova slika gradi `.pptx` (OOXML: prezentacija, master, četiri rasporeda, slajdovi, bilješke govornika, slike); `buildSlidesExportModel` izvodi naslove, brojeve i regije po rasporedu. Slika se ispisuje samo ako joj se SHA-256 slaže s onim u dokumentu; nedostajuća, zamijenjena ili nečitljiva slika (samo PNG i JPEG) zaustavlja izvoz sa zasebnim ishodom. Riječi iz `slidesExport` kataloga. Nema API-ja; ruta i PDF su SRV-V13-RUTA-IZVOZ.

## Tko ga zove

Poslužiteljski adapter koji je prethodno provjerio pristup radu i pročitao dokument.

## Koje podatke dira

Samo ulaz funkcija. Ne otvara bazu, pohranu ni mrežu.

## Što izvozi

`buildExportModel`, `renderDocx`, `renderOdt`, `renderWorkOdt`, `ODT_TYPE`, `A4_PAGE`, `writeZip` (deterministički ZIP; paket za Merlin, SRV-1110) i tipovi iz `index.ts`.

## Otvorene stavke

ODT: formula se ispisuje kao TeX tekst s brojem, kao u DOCX-u (ne kao ODF formula); obrezivanje slike računa na 96 točaka po inču izvorne slike; slike iz pohrane se kao i u DOCX ruti još ne čitaju (`images` izostaje, pa je slika „nedostupna").

Bajtovi privitaka slika još se ne čitaju iz pohrane (tablica privitaka je zaseban SRV zadatak): `renderDocx` prima `images` (id privitka u bajtove), a bez njih ili uz neslaganje SHA-256 slika se ispisuje kao nedostupna; navodi, fusnote i unakrsne poveznice u izvozu; ruta i ugovor `/api/v1`.

## Što ne smije uvoziti

Vrijede rubovi iz [karte servera](../../../docs/server-map.md): `domain` kroz `index.ts`.
