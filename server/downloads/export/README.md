# server/downloads/export

Izvoz rada (DOCX, ODT, `.pptx` slajdova; PDF slijedi) u području [preuzimanja](../README.md). SRV-10D, val 10.

## Što radi

Iz dokumenta v4 (`CanonicalDocumentV4`) izvodi blokove za ispis (`buildExportModel`): brojeve poglavlja, ispisa koda, okvira i formula po redoslijedu pojavljivanja (ugovor v4, §8), naslov iz prvog naslova razine 1. `renderDocx` slaže naslovnicu i blokove u DOCX, uključujući tablice (naslov, zaglavlje, pruge, boje, spajanje ćelija, izvor) i slike (privitak provjeren hashom, obrezivanje, širina, poravnanje, izvor); vodoravna tablica ili slika stoji u vlastitom odjeljku (`landscape`). Formule (`formula`, `inlineFormula`) su prave Word jednadžbe (OMML, `omml.ts`): LaTeX → MathML (Temml, MIT, s mhchem `\ce`) → vlastiti pretvarač u `m:oMath`; razlomci, korijeni, indeksi, sume i integrali, zagrade, matrice, akcenti i tekst postaju Wordovi objekti koje je moguće uređivati. Formula koja se ne može pretvoriti (neispravan LaTeX, dulja od 4000 znakova) ispisuje se kao LaTeX tekst, nikad se ne gubi. Isti ulaz daje iste bajtove (ZIP bez sažimanja, fiksno vrijeme).

Oblik stranice (`PageSetup`) i podaci naslovnice (`ExportCover`) dolaze od pozivatelja iz profila pravila fakulteta, zadatka i prijave; dokument ih ne nosi (ugovor v4, §7). Riječi koje izvoz ispisuje (`ExportLabels`) dolaze iz kataloga poruka, ne iz koda.

ED-PAPIR-WORD-SRV: DOCX i ODT rada (`work.export.get`, `work.export-odt.get`) uzimaju oblik stranice iz pravila fakulteta koja rad slijedi (`app.work_export_format`, isti odgovor za studenta i nastavnika, PRODUCT §5 pr. 5). `pageSetupOf` (`faculty-page.ts`) čita provjereno pravilo margina (1 do 5 cm po strani) te font, veličinu i prored paketa; u DOCX-u to su `w:pgMar` po strani i `w:docDefaults` (prored `line` = prored × 240, `w:after` 120), a u ODT-u margine izgleda stranice i `style:default-style`. Bez pravila fakulteta stranica je `A4_PAGE`, pa je datoteka bajt-jednaka dosadašnjoj (test `faculty-page.test.ts`). S pravilima se mijenja i otisak snimke (`X-Export-Snapshot-Sha256`), jer oblik stranice ulazi u snimku.

`renderOdt` (IZVOZ-ODT-SRV) isti model piše kao OpenDocument Text 1.2 (naslovnica, naslovi, popisi, citati, ispisi koda, okviri, formule, tablice sa spajanjem ćelija, zaglavljem i prugama, slike s obrezivanjem, fusnote kao `text:note`, poveznice, vodoravni odjeljci kao zaseban stil stranice); `renderWorkOdt` smrzava isti izvozni zapis kao DOCX, pa ista verzija daje isti `X-Export-Snapshot-Sha256` u oba oblika. ODT se piše izravno kao ODF XML u istom determinističkom ZIP-u (prvi zapis `mimetype`, nepakiran), bez nove ovisnosti; otvara ga LibreOffice. Ruta je `work.export-odt.get` (`server/http/work-export/odt.ts`), jer bi novi `format` na `work.export.get` lomio ugovor.

Crte tablice (TABLICA-WORD-SRV, `server/domain/lekta/table-lines.ts`): tablica ima crte svih redaka i stupaca, crne kao tekst, kao na studentovom listu. Tri crte bez okomitih (iznad, ispod zaglavlja i na dnu) dobivaju samo profili čije službene upute to traže:

| Profil                                                     | Izvor u Lekti (`data/sources`)                                                     | Što piše                                                                                                                                                    |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ffst-diplomski`, `ffst-zavrsni`                           | `ffst/ffst-predlozak-zavrsnoga-diplomskoga-final.docx`                             | „Vodoravne crte upotrebljavaju se na vrhu i dnu tablice […]. Okomite se crte u tablici ne upotrebljavaju.”                                                  |
| `ffzg-psihologija-diplomski`                               | `ffzg/ffzg-psihologija-diplomski-2024.docx`                                        | „Treba izbjegavati okomite crte u tablicama, a vodoravnima treba odvajati tek zaglavlje tablice od ostalog dijela, ili pak neke cjeline tablice međusobno.” |
| `ffzg-sociologija-diplomski`                               | `ffzg/ffzg-socio-diplomski-2014.pdf`                                               | isto pravilo                                                                                                                                                |
| `ffos-psihologija-diplomski`                               | `ffos/ffos-psihologija-diplomski-2015.pdf`                                         | isto pravilo                                                                                                                                                |
| `kifos-diplomski`, `kifos-zavrsni`                         | `kifos/kifos-upute-2024.pdf`                                                       | „[…] izbjegavati okomite crte u tablicama, a vodoravnim odvajati tek zaglavlje tablice od ostalog dijela […]”                                               |
| `unizd-psihologija-diplomski`, `unizd-psihologija-zavrsni` | `unizd/unizd-psihologija-upute-diplomski.pdf`, `unizd/unizd-psihologija-upute.pdf` | isto pravilo kao psihologija na FFZG-u                                                                                                                      |
| `unizd-sociologija-diplomski`                              | `unizd/unizd-sociologija-upute-dipr-2014.pdf`                                      | isto pravilo                                                                                                                                                |

Punu mrežu zadržavaju i profili koji tri crte samo preporučuju ili opisuju (specijalistički rad na EFST-u, MEFST, FHS). BAK izrijekom traži okomite crte.

Tablica i prijelom stranice (TABLICA-CIJELA): redak tablice ne lomi se na dvije stranice („Redovi tablica se nikako ne smiju lomiti na dvije stranice”, MEFST; nijedna pregledana uputa ne traži suprotno). To vrijedi samo ako po procjeni (`table-fit.ts`) svaki redak tablice sigurno stane na stranicu. Inače se retci smiju lomiti, jer LibreOffice, koji radi i PDF, uz označen redak viši od stranice zna odrezati ili izostaviti tekst. Prvi redak nikad nema tu oznaku: ispod naziva koji ostaje uz tablicu LibreOffice zna izostaviti idući redak, pa umjesto toga odlomci prvog retka drže svoje retke zajedno. U Wordu se zaglavlje ne ponavlja u tablici s ćelijom spojenom preko više redaka, jer LibreOffice uz ponovljeno zaglavlje ondje zna izgubiti tekst. `server/tests/equality/table-rows.test.ts` broji riječi u dobivenom PDF-u.

Tablica koja stane na stranicu ostaje cijela, zajedno s nazivom i izvorom, kad to službene upute traže ili preporučuju (`server/domain/lekta/table-whole.ts`). Viša tablica lomi se između redaka. U ODT-u ostaje cijela samo ako i po procjeni stane, jer bi viša ostavila svoj naziv sam na prethodnoj stranici.

| Profili                                                                    | Obveza      | Što piše                                                                                    |
| -------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------- |
| `foi-*`, `grad-*`                                                          | traži       | „naziv tablice, izvor i sama tablica moraju biti na istoj stranici”                         |
| `mefos-*`                                                                  | traži       | „Tablice i slike treba urediti na način da se ne prelamaju na više stranica”                |
| `vub-*` (sestrinstvo)                                                      | traži       | „Manje tablice, koji nisu veće od jedne stranice, uvijek treba postaviti na jednu stranicu” |
| `fesb-*`, `gradri-*`, `riteh-*`, `oss-specijalisticki`, `pfri-*`, `uaos-*` | preporučuje | „izbjegavati prelamanje tablice preko dvije (ili više) stranica”                            |
| `fdmz-diplomski`                                                           | preporučuje | „ne bi trebale prelamati preko dvije ili više stranica”                                     |
| `mefst-diplomski`                                                          | preporučuje | „izbjegavajte lomljenje tablica na više stranica”                                           |

Otvoreno: PMF biologija na idućoj stranici traži „Tablica X. nastavak”. Word to ne može ispisati sam.

`renderWorkText` (LEKTA-IZVOZ-VERZIJE) daje spremljeni tekst verzije bez pravila oblikovanja: ZIP s `rad.json` (točni bajtovi, SHA-256 u `X-Text-SHA256`) i `rad.txt` (čitljiv prikaz; slike su označene, tablice i formule ispisane, navodi upućuju brojem na popis izvora). Ruta je `work.export-text.get` (`server/http/work-export/text.ts`).

`renderSlidesPptx` (SRV-V13-IZVOZ-PPTX) iz zamrznute snimke slajdova (točni JCS bajtovi, `verifySlidesSnapshot`) i bajtova slika gradi `.pptx` (OOXML: prezentacija, master, četiri rasporeda, slajdovi, bilješke govornika, slike); `buildSlidesExportModel` izvodi naslove, brojeve i regije po rasporedu. Slika se ispisuje samo ako joj se SHA-256 slaže s onim u dokumentu; nedostajuća, zamijenjena ili nečitljiva slika (samo PNG i JPEG) zaustavlja izvoz sa zasebnim ishodom. Riječi iz `slidesExport` kataloga. Nema API-ja; ruta i PDF su SRV-V13-RUTA-IZVOZ.

LEKTA-IZVOZ-STIL (DAN-1678): Word, ODT i PDF ispisuju navode i popis literature u stilu fakulteta, isto kao list. Tekst navoda, bilješki i popisa daje `printedReferences` (`server/domain/citation`), koji web i poslužitelj provjeravaju istim primjerima. U stilu `fusnote` navod je prava fusnota u zajedničkom nizu. Popis stoji na kraju, pod naslovom „Literatura” bez broja; ako rad već završava poglavljem „Literatura”, „Popis literature” ili „Bibliografija”, popis ide u njega. Stil ulazi u izvozni zapis samo kad rad ima navod, pa je rad bez navoda bajt-jednak dosadašnjem.

Pozivatelj mora reći kako se navodi ispisuju (`ExportCitations`). `legacy` je dosadašnji ispis: do v4 bez navoda, u v5 brojčano. Smiju ga tražiti samo pozivatelji s popisa u `styled-citations.test.ts`: osobni podaci do DAN-1679 (paket dotad ima oznaku `citations_not_printed` i rečenicu u `procitaj-me.txt`) te točan tekst, koji ne prati stil.

ED-FAK-01: u DOCX-u rada v5 brojevi tablica, slika, ispisa koda, okvira i formula su polja `SEQ`, a unakrsne poveznice polja `REF` na skrivenu oznaku cilja (`docx-fields.ts`), pa ih Word može ponovno izbrojiti; ispisani broj ostaje isti. Cilj ispisan bez broja (naslov) ostaje običan tekst. Fusnote su prave Wordove fusnote; naslovi nose razinu strukture, a citat, ispis koda i oznaka fusnote imaju imenovane stilove. Rad v1 do v4 daje iste bajtove kao prije.

## Tko ga zove

Poslužiteljski adapter koji je prethodno provjerio pristup radu i pročitao dokument.

## Koje podatke dira

Samo ulaz funkcija. Ne otvara bazu, pohranu ni mrežu.

## Što izvozi

`buildExportModel`, `renderDocx`, `renderOdt`, `renderWorkOdt`, `ODT_TYPE`, `A4_PAGE`, `pageSetupOf`, `writeZip` (deterministički ZIP; paket za Merlin, SRV-1110) i tipovi iz `index.ts`.

## Otvorene stavke

ODT: formula se ispisuje kao TeX tekst s brojem, kao u DOCX-u (ne kao ODF formula); obrezivanje slike računa na 96 točaka po inču izvorne slike; slike iz pohrane se kao i u DOCX ruti još ne čitaju (`images` izostaje, pa je slika „nedostupna").

Bajtovi privitaka slika još se ne čitaju iz pohrane (tablica privitaka je zaseban SRV zadatak): `renderDocx` prima `images` (id privitka u bajtove), a bez njih ili uz neslaganje SHA-256 slika se ispisuje kao nedostupna. Unakrsne poveznice radova do v4 još se ne ispisuju.

## Što ne smije uvoziti

Vrijede rubovi iz [karte servera](../../../docs/server-map.md): `domain` kroz `index.ts`.
