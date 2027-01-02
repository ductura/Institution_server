# Pregled uvoza DOCX-a kao dokument v4 (izvadak za WEB)

Zadatak UVOZ-DOCX-FUSNOTE-SRV, odluka vlasnika 30. 11. 2026. (Ductus#2063). Mjerodavni su ugovor rute u [`server/contracts/routes/import.ts`](../../server/contracts/routes/import.ts) (`work.imports.preview.post`), ADR [manifest uvoza v2](../adr/import-manifest-v2.md) §5 i [shema dokumenta v4](document-schema-v4.md). Ovaj dokument je samo sažetak za WEB; u nesuglasju vrijedi ugovor.

## Ruta

`POST /api/v1/works/{documentId}/imports/preview`, samo student vlasnik rada, kao `application/json`:

```json
{ "fileBase64": "<standardni Base64, najviše 2 MiB>", "fileName": "Seminar.docx" }
```

Tijelo zahtjeva je isto kao za `work.imports.post`. Prima samo DOCX.

## Odgovor 200

| Polje                        | Što                                                                                                                                                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `importId`, `manifestSha256` | id i SHA-256 kanonskog manifesta `ductus-import-manifest-v2`; ništa se ne sprema, pa svaki poziv daje novi id                                                                                                                                                                  |
| `source`, `evidenceKind`     | uvijek `import` i `imported`                                                                                                                                                                                                                                                   |
| `fileFormat`                 | uvijek `docx`                                                                                                                                                                                                                                                                  |
| `content`                    | dokument v4: `paragraph`, `heading` (razina 1 do 3), `bulletItem`, `quote` i `table`; tekst s oznakama `bold`, `italic` i uvijek `imported`; fusnota kao inline atom `{ "type": "footnote", "text": "…" }`                                                                     |
| `traces`                     | tragovi kao u `work.imports.post` (`comment`, `deletion`, `insertion`, s brojem)                                                                                                                                                                                               |
| `omitted`                    | što nije preneseno, `{ "omittedKind": "...", "count": n }`, kanonskim redom; prazan popis znači da čitač nije izostavio ništa s popisa vrsta niže. Iznimka: na ovoj ruti i pregledu sa slikama podcrtavanje se ne prenosi i ne broji, pa samo podcrtan tekst daje prazan popis |
| `rawByteLength`, `fileName`  | veličina datoteke i normalizirani naziv ili `null`                                                                                                                                                                                                                             |

Vrste u `omitted` (WEB ih prikazuje svojim tekstom iz kataloga poruka):

| `omittedKind`  | Značenje za prikaz                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| `comment`      | komentari                                                                                                     |
| `endnote`      | endnote                                                                                                       |
| `equation`     | jednadžbe koje nisu postale formule (prazne, prevelike ili samo kao tekst LaTeX-a u naslovu, ćeliji, fusnoti) |
| `field`        | polja (ostaje samo njihov prikazani tekst)                                                                    |
| `footnote`     | fusnote koje nisu mogle ostati (u naslovu ili ćeliji tablice, prazne ili preduge)                             |
| `headerFooter` | zaglavlja i podnožja                                                                                          |
| `image`        | slike i crteži                                                                                                |
| `table`        | tablice prenesene kao odlomci ili ugniježđene tablice spojene u ćeliju                                        |
| `textBox`      | okviri teksta                                                                                                 |

Tablica v4: `rows` je niz redaka jednake širine s čistim tekstom ćelija (prazna ćelija je `""`), `header` je `true` kad je prvi redak u Wordu označen kao zaglavlje, a `merges` (ako postoji) navodi spojene ćelije `{row, column, rowSpan, columnSpan}`.

Podcrtavanje i formule nisu u shemi ove rute ni pregleda sa slikama: podcrtani tekst dolazi bez oznake, a svaka jednadžba kao tekst LaTeX-a (samostalna kao zaseban odlomak) i broji se u `equation`. Oboje kao oznaku i čvor daju pregledi s popisima (dokument v5).

## Greške

| Status    | `error`                          | Kada                                                |
| --------- | -------------------------------- | --------------------------------------------------- |
| 401       | `unauthorized`                   | nema sesije                                         |
| 403       | `import_not_allowed`             | zadatak ne dopušta uvoz ili je rad predan           |
| 404       | `not_found`                      | tuđi, nepostojeći ili neispravan rad, ili nastavnik |
| 413       | `body_too_large`                 | datoteka veća od 2 MiB                              |
| 415       | `unsupported_media_type`         | nije `application/json`                             |
| 400 / 422 | `invalid_json` / `invalid_input` | neispravno tijelo ili Base64                        |
| 422       | `invalid_document`               | PDF, ODT ili DOCX koji čitač odbija                 |
| 503       | `unavailable`                    | privremena greška                                   |

## Granica

Pregled se još ne može potvrditi: baza prima samo manifest v1. Uvoz u rad i dalje ide kroz `work.imports.post` i `work.imports.confirm.post` (dokument v2). Pohrana i potvrda manifesta v2 su zaseban korak.

## Pregled sa slikama: `work.imports.preview-images.post` (UVOZ-SLIKA-SRV)

`POST /api/v1/works/{documentId}/imports/preview-images`: isti ulaz, ista vrata i iste greške kao pregled iznad, koji ostaje nepromijenjen (proširenje njegova odgovora lomi ugovor). Razlika: PNG i JPEG slike iz DOCX-a spremaju se kao privici rada istim putem kao `work.attachment.post` (bez metapodataka, uz ograničenja veličine i kvotu rada), a `content` ima blok `image` iza odlomka koji ga je sadržavao: `attachmentId`, `attachmentSha256`, `widthPercent` (20 do 100, iz veličine u Wordu), `align: center`. Alt tekst iz DOCX-a se ne prenosi: dokument v4 nema polje za alt tekst, a `title` je vidljiv naslov slike (Word često sam upiše generirani opis). Dodavanje polja `alt` je odluka o ugovoru dokumenta (vlasnik).

Granice: slika do 5 MiB, najviše 50 različitih slika i 20 MiB po datoteci. Slika koju spremanje ne prihvaća (drugi tip, GIF/EMF/SVG, slika vezana izvana, preko granice, kvota rada) ostaje u `omitted` kao `image`. Jedini zapis je privitak (samo dodavanje; isti bajtovi su isti privitak); sam uvoz se još ne sprema.

## Pregled s popisima: `work.imports.preview-lists.post` (ED-POB-120-SRV)

`POST /api/v1/works/{documentId}/imports/preview-lists` (ugovor API-ja 1.508.0): isti ulaz, ista vrata, iste greške i isto spremanje slika kao pregled sa slikama. Oba starija pregleda ostaju nepromijenjena. Razlika je u `content`, koji je dokument v5 (`schemaVersion: 5`), i u popisima:

- `level` je razina iz Worda, 0 do 8 (stariji pregledi režu na 2).
- `listStyle` je oblik oznake ([shema v5](document-schema-v5.md), odjeljak 2.16). Izostavljen je kad je oblik uobičajen za tu razinu.
- `start` je broj stavke (odjeljak 2.17). Piše se samo kad se razlikuje od broja koji bi stavka dobila brojenjem; tako se čuvaju popis koji počinje od 4 i dva odvojena popisa zaredom.
- `orderedItem` dolazi za svako brojčano ili slovno numeriranje, a `bulletItem` za znak.

WEB mora poznavati ta polja prije nego što pozove rutu. Pregled se, kao ni ostali, još ne može potvrditi; uvoz kroz `work.imports.post` i dalje gubi oblik i broj.

Granice: oblik kojeg u v5 nema postaje najbliži (`a.` postaje `a)`, `01.` postaje `1.`), a nepoznat znak uobičajeni znak razine. Popis od 0 počinje od 1. Od broja s više razina (1.1) ostaje samo vlastiti broj. Izričit početak jednak sljedećem broju se ne zapisuje jer je prikaz isti. Oznake popisa u ćelijama tablice nisu tekst i ne prenose se. Neispravan dio numeriranja odbija datoteku samo na ovoj ruti (`invalid_document`).

## Pregled prije odluke: `work.imports.review.post` (UVOZ-PREGLED-BEZ-SLIKA-SRV)

`POST /api/v1/works/{documentId}/imports/review` (ugovor API-ja 1.510.0): isti ulaz, ista vrata, iste granice i greške te isti oblik odgovora kao pregled s popisima, ali se ne sprema ništa, ni privitak. `content` nema bloka `image`, a svaka slika iz DOCX-a broji se u `omitted` kao `image`, i ona koju bi pregled s popisima spremio.

WEB ovu rutu zove dok student još odlučuje. Kad student prihvati uvoz, ista datoteka ide na `work.imports.preview-lists.post`, koji sprema slike i vraća sadržaj s njima. Svaki poziv daje novi `importId` i nove id-jeve blokova, pa se u rad dodaje sadržaj drugog odgovora.

### Izostavljeno oblikovanje: `formattingOmitted` (UVOZ-IZOSTAVLJENO-SRV)

Od ugovora API-ja 1.511.0 odgovor ove rute ima i `formattingOmitted: [{ kind, count }]`: oblikovanje koje je u DOCX-u, a nema ga **ni** u `content` ovog odgovora **ni** u sadržaju koji sprema `work.imports.post`. Ostali pregledi to polje nemaju, a `omitted` i manifest su nepromijenjeni. Poslužitelj ga šalje uvijek: `[]` znači da ništa s popisa nije izostavljeno. Polja nema samo u odgovoru starijeg poslužitelja, pa je u ugovoru neobavezno.

- Uvoz danas sprema dokument v2, koji tablicu razlaže u odlomke. Zato se podebljano, kurziv, naslovi, stavke popisa i granice odlomaka u ćeliji ne broje, iako ih tablica u `content` nema. Fusnota u v2 nema, pa se njihovo oblikovanje broji.
- Ne broji se ni ono što `content` ima, a uvoz ne sprema: jednostruko podcrtavanje običnog teksta, formule te brojevi i razine popisa. To WEB navodi zasebnom rečenicom.
- **Brojanje se mijenja kad uvoz prijeđe na dokument v5:** tada se oblikovanje u ćeliji doista gubi i mora se početi brojiti.
- `kind` je kratka oznaka (`^[a-z][A-Za-z0-9]{0,63}$`), jednom po popisu, poredana po abecedi. Popis oznaka **nije zatvoren**: nepoznatu oznaku WEB prikazuje općim tekstom.
- `count` je cijeli broj od 1. Popis ima najviše 32 stavke.
- Samo oznake i brojevi, nikad tekst, boja ni odredište poveznice.

| `kind`           | Značenje za prikaz                                                                                                                                                        | `count` broji   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `alignment`      | poravnanje koje nije lijevo (sredina, desno, obostrano)                                                                                                                   | odlomke         |
| `bold`           | podebljano u fusnoti ili iz stila                                                                                                                                         | dijelove teksta |
| `caps`           | velika slova kao oblikovanje, a kapitalke ako nisu prenesene (tekst ostaje kako je upisan)                                                                                | dijelove teksta |
| `color`          | boja teksta koja nije crna ni automatska, a nije prenesena                                                                                                                | dijelove teksta |
| `fontSize`       | veličina slova zadana u samom tekstu                                                                                                                                      | dijelove teksta |
| `headingLevel`   | naslovi razine 4 do 9 (postaju razina 3) i naslovi u fusnoti (postaju tekst)                                                                                              | naslove         |
| `headingNumber`  | broj ili oznaka numeriranog naslova                                                                                                                                       | naslove         |
| `hiddenText`     | skriveni tekst iz Worda (izravno ili iz stila); u sadržaju ostaje i **postaje vidljiv**                                                                                   | dijelove teksta |
| `highlight`      | isticanje ili sjenčanje teksta koje nije preneseno                                                                                                                        | dijelove teksta |
| `indent`         | uvlaka zadana na samom odlomku                                                                                                                                            | odlomke         |
| `italic`         | kurziv u fusnoti ili iz stila                                                                                                                                             | dijelove teksta |
| `lineBreak`      | prijelom retka, i kraj odlomka u fusnoti (postaje razmak)                                                                                                                 | prijelome       |
| `link`           | odredište poveznice koje nije preneseno (tekst ostaje)                                                                                                                    | poveznice       |
| `listMarker`     | broj stavke popisa u ćeliji tablice, broj ili znak stavke u fusnoti te citata u popisu                                                                                    | stavke          |
| `pageBreak`      | prijelom stranice, stupca ili odjeljka zadan u samom tekstu                                                                                                               | prijelome       |
| `strikethrough`  | precrtano, jednostruko i dvostruko                                                                                                                                        | dijelove teksta |
| `subscript`      | indeks (spušteni tekst)                                                                                                                                                   | dijelove teksta |
| `superscript`    | eksponent (podignuti tekst)                                                                                                                                               | dijelove teksta |
| `symbol`         | **izgubljen sadržaj**: znak iz fonta sa simbolima; umetnutog u tekstu više nema, a upisan (privatno područje Unicodea) ostaje bez svojeg fonta, pa se ne vidi kao u Wordu | znakove         |
| `tab`            | tabulator (postaje razmak)                                                                                                                                                | tabulatore      |
| `underline`      | jednostruko podcrtano u ćeliji tablice, fusnoti ili iz stila                                                                                                              | dijelove teksta |
| `underlineStyle` | podcrtavanje koje nije jednostruko (dvostruko, valovito, točkasto); ne ostaje ni obično                                                                                   | dijelove teksta |

Dio teksta je neprekinut niz istog oblikovanja unutar odlomka, koliko god ga Word razlomio. Izgled se čita kao u Wordu: iz samog teksta, pa stila znaka, stila odlomka i zadanih postavki datoteke; veličina, uvlaka i prijelom broje se samo kad su zadani izravno. Izgled koji naslovu, citatu i poveznici daje njihov stil ne broji se, osim kad stil skriva tekst; u fusnoti se izgled citata broji, jer ondje citata nema. Fusnota ili tablica izostavljena u cijelosti ostaje u `omitted` i njezino se oblikovanje ne broji dvaput.

Na popisu nisu vrsta slova (font), prored i razmaci, izgled tablice (obrubi, boje, stil tablice) i oblik oznake popisa sveden na najbliži.

## Komentari iz Worda: `comments` i `commentsUnread` (ED-POB-36-SRV)

Od ugovora API-ja 1.594.0 student uz uvezeni DOCX dobiva i komentare iz njega, da ih WEB pokaže kao zadatke. Polja su u odgovorima devet ruta: `work.imports.post`, `work.imports.review.post`, `work.imports.preview-lists.post`, `work.imports.review-full.post`, `work.imports.preview-full.post`, `work.imports.review-cited.post`, `work.imports.preview-cited.post`, `work.imports.review-file.post` i `work.imports.preview-file.post`. Druge rute ih nemaju, a svih devet otvara samo student vlasnik rada; nastavnik i mentor ih ne dobivaju.

- `comments: [{ nodeId, quote, text, shortened }]`: najviše 200, redom kojim stoje u tekstu; oni bez mjesta su na kraju.
  - `nodeId` je id bloka iz `content` **istog** odgovora u kojem komentar počinje (za ćeliju tablice id tablice; u dokumentu v2, gdje tablica postaje odlomke, id odlomka). `null` je za komentar koji ne stoji ni u jednom bloku, npr. u zaglavlju ili fusnoti. Komentar u praznom odlomku pripada sljedećem bloku.
  - `quote` je komentirani tekst, do 300 znakova, ili `null`.
  - `text` je tekst komentara, 1 do 2000 znakova, odlomci odvojeni znakom novog retka. Uvijek je običan tekst: WEB ga ne tumači kao oznake ni poveznice.
  - `shortened` kaže da je `text` ili `quote` skraćen.
- `commentsUnread: [{ reason, count }]`: komentari kojih u popisu nema, svaki razlog najviše jednom: `empty` (bez teksta), `limit` (preko granice broja ili nedopušten tekst), `reply` (odgovor na komentar), `resolved` (u Wordu označen kao riješen).

Autor, inicijali i datum se ne čitaju, pa ih nema ni u odgovoru, ni u zapisu, ni u logu. Poslužitelj komentare ne sprema: nisu u sadržaju rada, manifestu, hashevima, predaji, izvozu ni reprodukciji, a trag i `omitted` i dalje nose samo broj. Zato ih WEB nakon uvoza čuva na uređaju; ponovljen zahtjev s istom datotekom vraća iste komentare. Za PDF polja nema, a nema ih ni odgovor starijeg poslužitelja.

## Pregledi s oblikom teksta: `work.imports.review-full.post` i `work.imports.preview-full.post` (ED-POB-120-SRV)

`POST /api/v1/works/{documentId}/imports/review-full` i `.../imports/preview-full` (ugovor API-ja 1.526.0): `review-full` je kao `review` (ništa se ne sprema), a `preview-full` kao `preview-lists` (slike se spremaju); ulaz, vrata, granice i greške su isti. `content` je dokument v5 koji uz popise nosi i oblik teksta koji čitač nalazi u DOCX-u: `align` i `indent` odlomka te oznake `strike`, `smallCaps`, `sup`, `sub`, `textColor`, `letterSpacing` i `highlight`, u oblicima iz [document-schema-v5](document-schema-v5.md) §2 i §3. Posljednje tri i `smallCaps` čitaju se samo kad su postavljeni na samom tekstu, ne iz stila. Boja teksta prenosi se samo ako je jedna od 13 boja dokumenta, razmak slova samo od −40 do 200 dvadesetina točke, a podloga samo ako crni tekst na njoj ima kontrast barem 3 : 1; markeri iz Worda dobivaju svijetlu nijansu iste boje. Od ugovora API-ja 1.601.0 (ED-POB-117-SRV) odlomak nosi i `layout` te `style`, a sadržaj popis `paragraphStyles` s korisnikovim stilovima odlomka iz DOCX-a (document-schema-v5 §2.24). Polje koje čitač još ne čita ne šalje se. Obje rute javljaju `formattingOmitted`, popis oblikovanja koje sadržaj nema. Starije rute ostaju nepromijenjene: WEB prelazi na nove kad ih njegov uređivač zna prikazati.

## Pregledi s navodima: `work.imports.review-cited.post` i `work.imports.preview-cited.post` (ED-POB-34-SRV)

`POST /api/v1/works/{documentId}/imports/review-cited` i `.../imports/preview-cited` su kao `review-full` i `preview-full` (isti ulaz, vrata, granice, greške i polja), ali navod koji je u DOCX upisao Zotero ili Mendeley ostaje navod: u `children` na istom mjestu stoji čvor `citation`, a `content.sources` nosi svaki navedeni zapis jednom, u obliku iz [document-schema-v5](document-schema-v5.md) §2.12 i §2.13. Starije rute ostaju nepromijenjene i taj navod i dalje daju kao tekst.

- **Što se čita.** Polje `ADDIN ZOTERO_ITEM CSL_CITATION`, polje `ADDIN CSL_CITATION` (Mendeley Desktop) i kontrola sadržaja s oznakom `MENDELEY_CITATION_v3_` (Mendeley Cite).
- **Strani sadržaj.** Zapis u polju nije pouzdan: najviše 256 Ki znakova po polju, JSON do 16 razina (provjerava se prije čitanja), 20 izvora u navodu i 500 u radu. Adrese iz zapisa samo se uspoređuju kao tekst; poslužitelj ih ne otvara.
- **Kad ostaje tekst.** Navod koji se ne može prenijeti cijel ostaje tekst kakav se vidi u Wordu i broji se u `omitted` kao `field`: neispravan ili prevelik zapis, vrsta izvora koju dokument v5 nema, oznaka mjesta koja nije stranica, poglavlje, članak, stavak ili točka, samo ime autora, autor u rečenici („Šumić (2019) tvrdi”), navod koji je student ručno promijenio, te navod čiji zapis ne sadrži izvorni tekst, pa se ne može znati je li mijenjan. Isto vrijedi za navod u naslovu, ćeliji tablice i fusnoti te za popis literature.
- **Isti izvor.** Zapisi se spajaju samo kad je sigurno da su isti: po adresi u Zoteru ili Mendeleyu, po DOI-ju uz isti naslov, ili kad se ne razlikuju ni u čemu. Dva zapisa s istim naslovom, godinom i autorom inače ostaju dva izvora (npr. 2019a i 2019b), pa se isto djelo iz dva programa bez DOI-ja može pojaviti dvaput.
- **Id izvora** ovisi samo o radu i zapisu, pa ista datoteka daje iste id-ove. Poslužitelj u pregledu ne sprema izvore. Prije nego što sadržaj uđe u rad, WEB ih upisuje putem `student.work-source-records.put`; ponovljen upis istog id-a ne stvara drugi izvor. Izvor koji u popisu rada već postoji pod istim id-om WEB ne prepisuje, jer ga je student možda ispravio.

## Pregledi s redcima, tabulatorima i crtom: `work.imports.review-file.post` i `work.imports.preview-file.post` (ED-POB-101-SRV, ED-POB-121-SRV)

`POST /api/v1/works/{documentId}/imports/review-file` i `.../imports/preview-file` su kao `review-cited` i `preview-cited` (isti ulaz, vrata, granice, greške i polja), ali `content` nosi još troje iz [document-schema-v5](document-schema-v5.md). Starije rute ostaju nepromijenjene.

- **Prijelom retka** (`w:br`, `w:cr`) u odlomku, naslovu, stavci popisa i citatu je `hardBreak` (§2.23). Prijelom stranice i stupca i dalje je razmak i broji se kao `pageBreak`, a prijelom retka u ćeliji i fusnoti kao `lineBreak`.
- **Tabulator** je `\t` u tekstu, a njegova mjesta `layout.tabStops` (§2.18), iz odlomka i iz stila. Mjesto izvan granica ugovora, okomita crta (`bar`) i sve iza dvadesetog mjesta se izostavlja.
- **Vodoravna crta** je `horizontalRule` (§2.36): prazan odlomak sa stilom „Horizontal Line” ili crta koju Word nacrta nakon tri crtice (`o:hr`).
- **Poveznica** na web ili adresu e-pošte (`http`, `https`, `mailto`, do 2048 znakova) je oznaka `link` na svojem tekstu. Poslužitelj adresu ne otvara. Svaki drugi cilj (skripta, datoteka, mjesto u istom dokumentu), poveznica zapisana kao polje te poveznica u ćeliji i fusnoti ostaju tekst i broje se kao `link` (ED-POB-35-SRV).
- **Natpis slike i tablice**: odlomak u Wordovu stilu natpisa (`caption`) tik uz sliku ili tablicu, čiji je broj jednak njezinu rednom broju u radu, postaje `title` bez oznake i broja („Slika 1. Hrast” → „Hrast”), a odlomka više nema. Natpis s drugim brojem, oblikovanjem, komentarom ili bez teksta ostaje odlomak. Kad je u datoteci izostavljena slika (ili tablica), svi natpisi te vrste ostaju odlomci, jer broj više ne kaže kojoj pripadaju. Poravnanje samog natpisa se ne prenosi (ED-POB-35-SRV).
- **Redoslijed za WEB**: rute zvati tek kad editor ta tri oblika prima i čuva; do tada ostati na `review-cited` i `preview-cited`.

## Pregled ODT-a: `work.imports.review-odt.post` (ED-POB-114-SRV, ED-POB-116-SRV, ED-POB-117-SRV)

`POST /api/v1/works/{documentId}/imports/review-odt` je kao `review-file` (isti ulaz, vrata, granice, greške i polja, ništa se ne sprema), ali prima samo ODT i `fileFormat` je `odt`. DOCX, PDF i svaka druga datoteka su 422 `invalid_document`; ostale rute ODT i dalje odbijaju.

- **Sadržaj** je dokument v5 s istim oblicima kao iz Worda: boja i podloga, velika i mala slova, razmak slova, razmaci i uvlake, nazvani stilovi, tabulatori, prijelomi retka, vodoravna crta, popisi, tablice i fusnote.
- **Ne donosi** komentare (samo broj u `traces` i `omitted`; `comments` je prazan), slike (broje se kao izostavljene) ni navode kao navode (ostaju tekst).

## Uvoz cijelog sadržaja: `work.imports.file.post` (ED-POB-62-SRV)

`POST /api/v1/works/{documentId}/imports/file` prima isto što i `preview-file` te neobavezan `requestKey`, a odgovara s 201: ista polja, `baseRevision` i `expiresAt` (60 minuta). Samo DOCX; ODT i PDF su 422 `invalid_document`.

- **Kada**: tek kad student potvrdi uvoz, jer slike tada postaju privici rada. Prije toga pregled daje `review-file`, koji ne sprema ništa.
- **Redoslijed**: `imports/file`, pa `work.imports.confirm.post` s `importId` i `manifestSha256` iz odgovora, pa `content` u rad. Oznaka `imported` je na svakom tekstu.
- **Ponovljeni zahtjev** s istim `requestKey` daje isti uvoz i isti sadržaj, a ponovljena potvrda isti `eventId`. Isti ključ s drugom datotekom je 422 `invalid_input`.
- **Navodi kao tekst**: uz `citations: false` navodi iz Zotera i Mendeleya ostaju tekst kakav se vidi u Wordu, a `content.sources` je prazan. Bez polja su navodi, kao u `preview-file`.
- **Zastarjela osnovna verzija**: ako je rad nakon pripreme dobio novu verziju, potvrda je 409 `import_revision_changed` i uvoz se priprema ponovno.
