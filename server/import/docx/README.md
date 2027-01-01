# server/import/docx

Čitač DOCX-a za uvoz (SRV-1803, M8.2), po ugovoru [import-contract](../../../docs/adr/import-contract.md) §4 i §7 i planu napada (klase Z, X, K).

- `zip.ts`: ZIP kontejner. Sve granice (broj unosa, veličina dijela i ukupno, omjer, šifriranje, putanja, duplikat) provjeravaju se iz središnjeg imenika prije raspakiravanja; dio se raspakira samo do prijavljene veličine (`fflate`, po 1 KiB ulaza), a lokalno zaglavlje, stvarna veličina i CRC-32 moraju se slagati sa središnjim imenikom.
- `xml.ts`: strogi XML s imenskim prostorima; DTD i entiteti se odbijaju (`XML_DTD`), dubina i broj atributa po elementu su ograničeni, a dekodiraju se samo pet predefiniranih entiteta i reference znakova, jednom.
- `package.ts`: pravila paketa iz ugovora za svaki tip sadržaja i svaku vezu svih `.rels` dijelova; makro, ugrađeni objekt i vanjski resurs odbijaju cijeli uvoz.
- `convert.ts`: glavni dio u dokument v2 (odlomak, naslov 1 do 3, stavka popisa, citat, podebljano, kurziv); obrisani tekst, kodovi polja, crteži i okviri ne ulaze; autor, datum i rsid se ne čitaju.
- `read-docx.ts`: cijelo čitanje stalnim redom, s granicom sadržaja odsječka (`CONTENT_TOO_LARGE`).
- `prepare.ts`: manifest s tri hasha (provjeren čitačem ugovora) i normalizirani naziv datoteke izvan svakog hasha (D-292).
- `convert-v4.ts`, `read-docx-v4.ts`, `prepare-v4.ts` (UVOZ-DOCX-FUSNOTE-SRV, ADR [manifest uvoza v2](../../../docs/adr/import-manifest-v2.md) §5): isti prolaz kao v2, ali u dokument v4: fusnota kao atom `footnote`, tablica kao tablica v4, tekst s oznakom `imported`, te popis izostavljenog po vrsti i broju u manifestu `ductus-import-manifest-v2`. Dio fusnota (`package.ts`, `footnotes: true`) čita se samo za v4.

Testovi grade izmišljene pakete u memoriji (`fixtures.test-support.ts`); u repou nema binarnih datoteka.

**Slike (UVOZ-SLIKA-SRV):** `package.ts` daje PNG ili JPEG po vezi `image` glavnog dijela (tip sadržaja i potpis moraju se slagati, inače je slika izostavljena i prebrojena). `convert-v4.ts` slike u glavnom tijelu daje kao blok `image` iza odlomka u kojem su (širina iz `wp:extent`, 20 do 100 %; alt tekst iz `wp:docPr descr` se ne prenosi jer dokument v4 nema polje `alt`, a `title` je vidljiv naslov slike). Čitač je čist: s `attached` (SHA-256 slike u privitak) gradi blokove, bez njega (prvi prolaz) samo skuplja `images` i slike broji kao izostavljene. Granice: slika do 5 MiB, najviše 50 različitih slika i 20 MiB po datoteci; ostalo ostaje `image` u popisu izostavljenog. Spremanje radi ruta `work.imports.preview-images.post` kroz postojeći servis privitaka.

**Popisi (ED-POB-120-SRV):** `numbering.ts` čita `word/numbering.xml` i broji stavke kao Word (zajednički brojač po apstraktnom popisu, `startOverride`, `lvlRestart`, numeriranje iz stila), pa stavkama dokumenta v5 daje razinu 0 do 8, `listStyle` i `start`. Uključuje ga samo `withLists`, koji šalju rute `work.imports.preview-lists.post`, `work.imports.review.post` i obje `-full` rute (samo one razlikuju i `lowerRomanParens` i `decimalMultilevel`); bez njega se dio numeriranja ne otvara, a izlaz v2 i v4 je isti kao prije.

**Komentari (ED-POB-36-SRV):** `comments.ts` čita tekst komentara (`word/comments.xml`) i prati mjesto kroz isti prolaz glavnog dijela, uz `withLists` (v4/v5) ili `withComments` (v2). Odgovore i riješene komentare prepoznaje iz `commentsExtended`; dio koji se ne može pročitati ne odbija datoteku. Autora, inicijale i datum ne čita, a sadržaj, tragovi, `omitted` i manifest ostaju isti. Broj i duljina su ograničeni (`server/contracts/import/comments.ts`).

**Izostavljeno oblikovanje (UVOZ-IZOSTAVLJENO-SRV):** `formatting.ts` uz `withLists` broji po vrsti oblikovanje kojeg nema ni u sadržaju pregleda ni u dokumentu v2 koji sprema `work.imports.post` (`formattingOmitted`); sadržaj, `omitted` i manifest ne mijenja. Vrste su u [import-preview-v4](../../../docs/contracts/import-preview-v4.md).

**Krug Ductura → Word → Ductura (WORD-KRUG):** uz `withLists` `readDocxV4` čita precrtano, eksponent, indeks, kapitalke, boju, razmak slova i podlogu teksta (`run-marks.ts`) te poravnanje i uvlaku odlomka u tijelu rada (rute pregleda ih zasad ne šalju jer ih oblik njihova odgovora nema, nego ih broje kao izostavljene); `server/http/import/word-roundtrip.test.ts` provjerava da izvoz pa uvoz daje iste odlomke. Broj naslova koji izvoz v5 dopisuje stoji pod skrivenom oznakom `_DucturaNum`, pa ga uvoz ne tipka u naslov; stariji izvozi (v1–v4) ostaju bajt u bajt kakvi su bili.

**Stilovi odlomka (ED-POB-117-SRV):** `paragraph-styles.ts` vlastite stilove Worda vraća kao `paragraphStyles` i `style` (ugovor v5 §2.24), samo za cijeli odgovor s popisima (`withLists` i `full`). Uzima samo ono što stil i njegovi vlastiti roditelji kažu, nikad Normal ni zadane vrijednosti datoteke.

**Navodi Zotera i Mendeleya (ED-POB-34-SRV):** uz `cited` u `prepare-v4.ts` čitač polje ili kontrolu sadržaja predaje u `citations.ts`, koji zapis CSL JSON (nepouzdan: granica duljine i dubine prije čitanja, bez otvaranja adresa) pretvara u čvor `citation` i zapise u `sources`. `convert.ts` prati samo krajnje vanjsko polje odlomka; navod zamjenjuje tekst tek kad je cijel valjan, inače tekst ostaje i broji se `field`. Bez `cited` čitanje je isto kao prije.
