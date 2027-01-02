# Dokument v5: precrtano, poravnanje i uvlaka odlomka, popis do devet razina, oblik i početni broj popisa, neobavezna polja tablice i slike, nepotpun izvor, navod više izvora, oblikovanje odlomka i teksta, odjeljci rada, prijelom retka, stilovi odlomka, makroi formula, notni zapis

ED-OGL-POPISI-SRV, `Risk: critical`. Ovaj ugovor je nasljednik [`document-schema-v4.md`](document-schema-v4.md) (dalje „ugovor v4”) i opisuje samo razliku prema njemu. Sve što ovdje nije rečeno vrijedi kako piše u ugovoru v4, a preko njega u ugovoru v3 i Ductusovu ugovoru v2. Određuje dokument v5, format koraka `ductus-edit-steps-v5`, v5 reviziju nula i datoteku konstanti za klijenta. Kod dolazi u tri PR-a iz odjeljka 11, a četiri neobavezna polja tablice i slike (odjeljci 2.4 do 2.7) u dva PR-a iz odjeljka 11.1.

Izvori:

- vlasnikove odluke 19. 12. 2026. (Ductus#2074, c.7859409946 i c.7859574659): v5 = v4 uz oznaku precrtanog teksta, poravnanje i uvlaku odlomka te razinu stavke popisa od 0 do 8; radovi v4 ostaju v4, bez pretvorbe; glavna verzija ugovora 6.0.0 odobrena je za PR 2 (odjeljak 11);
- ED-POB-64-SRV (Ductus#2077, 22. 12. 2026.; plan editora, ductura/.github#247): opis slike, širine stupaca, tekst oko slike i izvor grafikona kao neobavezna polja v5; rad v4 s njima se odbija;
- ED-POB-26-SRV (26. 12. 2026.): nepotpun izvor ostaje u radu i nosi oznaku, a svaka vrsta izvora ima DOI, ISBN, izdanje, prevoditelja, niz, stranice i datum pristupa (odjeljak 2.12);
- ED-FAK-04-SRV i ED-FAK-05-SRV (31. 12. 2026.): jedanaest dodanih vrsta izvora, od završnog rada i propisa do audiovizualne građe (odjeljak 2.12.1);
- ED-POB-29-SRV (26. 12. 2026.): više izvora u jednom navodu, tekst prije i poslije izvora, navod bez autora i vrsta mjesta u izvoru (odjeljak 2.13);
- ED-POB-120-SRV (27. 12. 2026.): oblik oznake i početni broj popisa (odjeljci 2.16 i 2.17);
- ED-POB-113-SRV, 114, 116, 118-SRV i 119-SRV (vlasnikov popis alata editora): prored, razmaci, prvi redak, okvir i sjenčanje odlomka, prijelom stranice, vrste podcrtavanja, boja teksta, mala velika slova i razmak znakova (odjeljci 2.18 i 3);
- ED-POB-120-SRV (drugi dio) i ED-POB-123-SRV (isti popis): vlastiti znak popisa, popis zadataka, popis pojmova te zaglavlje, podnožje, brojevi stranica, položaj papira i uvez po odjeljcima (odjeljci 2.19 do 2.22);
- R-190 (31. 12. 2026.): namjera citata, neobavezno polje `purpose` na svakom izvoru navoda (odjeljak 2.13);
- ED-POB-140-SRV (31. 12. 2026.): raspršeni i kružni grafikon kao vrste izvora grafikona (odjeljak 2.7);
- ED-POB-101-SRV (isti popis): prijelom retka u odlomku, naslovu, stavci popisa i citatu (odjeljak 2.23);
- ED-POB-117-SRV (isti popis): vlastiti stilovi odlomka s imenom (odjeljak 2.24);
- ED-POB-153 (31. 12. 2026.): tablica bez okomitih crta i bilješka ispod tablice (odjeljci 2.25 i 2.26);
- ED-POB-44 (31. 12. 2026.): makroi formula cijelog rada, neobavezno polje `formulaMacros` na vrhu dokumenta (odjeljak 2.27);
- ED-POB-159 (1. 1. 2027.): notni zapis, novi blok `music` (odjeljak 2.28);
- ED-POB-121-SRV (1. 1. 2027.): tabulatori odlomka i vodoravna crta (odjeljci 2.18 i 2.36);
- ED-POB-108-SRV (2. 1. 2027.): skupine popisa literature, neobavezno polje `bibliographyGroups` na vrhu dokumenta (odjeljak 2.38);
- ugovor v4 u cijelosti, osobito odjeljci 2.3 (razina stavke), 3 (oznake), 9 (koraci) i 10 (revizija nula);
- postojeći kod: `server/domain/document/{schema,validate,validate-v4,validate-marks-v4,edit-step,revision-zero,equality,normalize,text-blocks,word-count,consumers-v4}.ts`.

Gdje ugovor provodi odluku tehničkim izborom, uz pravilo piše „izbor ugovora”.

## Invarijanta

Kao u ugovoru v4: dokument v5 je jedan JCS (RFC 8785) objekt čiji SHA-256 pokriva sve, uključujući nova polja i oznaku. Rad ima jednu verziju od revizije nula do predaje. Radovi v1 do v4 ostaju bajt-jednaki i valjani: nijedan put ih ne pretvara u v5. Dokument v4 koji nosi polje ili oznaku iz ovog ugovora nije valjan dokument v4.

## 1. Gornja razina

- `schemaVersion` je JSON broj `5`; ključevi, `cover` i granica od 2 MiB kao u v4, a `sources` kao u v4 osim odjeljka 2.12. Uz njih smije stajati `formulaMacros` (odjeljak 2.27) i `bibliographyGroups` (odjeljak 2.38).
- `DOCUMENT_BLOCK_TYPES_BY_VERSION` dobiva `5` sa skupom blokova kao `4` te blokovima `music` (odjeljak 2.28) i `horizontalRule` (odjeljak 2.36). Taj `Map` ostaje jedini popis prihvaćenih verzija.
- `validateVersionedDocument` i `verifyVersionedDocumentSnapshot` čitaju dokument po njegovoj verziji: `4` po ugovoru v4, `5` po ovom ugovoru. Jedan validator (`validateRichDocument(doc, version)`) služi obje verzije, pa se pravila v4 ne mogu razići. `validateDocument` i dalje prima samo v1.
- Nove šifre dodane su na kraj popisa (`VALIDATION_ERROR_CODES`): `PARAGRAPH_ALIGN_INVALID`, `PARAGRAPH_INDENT_INVALID`, a za odjeljke 2.4 do 2.7 `IMAGE_ALT_INVALID`, `TABLE_COLUMN_WIDTHS_INVALID`, `IMAGE_WRAP_INVALID`, `IMAGE_CHART_SOURCE_INVALID`, a za 2.8 do 2.11 `TABLE_WIDTH_INVALID`, `TABLE_ALIGN_INVALID`, `TABLE_ROW_HEIGHTS_INVALID`, `TABLE_COLUMN_ALIGNS_INVALID`, a za 2.12 `SOURCE_DOI_INVALID`, `SOURCE_ISBN_INVALID`, `SOURCE_TRANSLATOR_INVALID`, a za 2.13 `CITATION_LOCATOR_KIND_INVALID`, `CITATION_PREFIX_INVALID`, `CITATION_SUFFIX_INVALID`, `CITATION_SUPPRESS_AUTHOR_INVALID`, `CITATION_ALSO_INVALID`, a za 2.14 i 2.15 `TABLE_VERTICAL_ALIGN_INVALID`, `TABLE_CELL_ALIGNS_INVALID`, a za 2.16 i 2.17 `LIST_STYLE_INVALID`, `LIST_START_INVALID`, a za 2.18 `LAYOUT_INVALID`, `LAYOUT_VALUE_INVALID`, `LAYOUT_BORDER_INVALID`, a za 2.19 do 2.22 `LIST_MARKER_INVALID`, `LIST_CHECKED_INVALID`, `PARAGRAPH_DEFINITION_INVALID`, `SECTION_INVALID`, `SECTION_VALUE_INVALID`, `SECTION_RUNNING_INVALID`, a za `purpose` iz 2.13 `CITATION_PURPOSE_INVALID`, a za 2.12.1 `SOURCE_DATE_INVALID`, `SOURCE_INTERVIEWER_INVALID`, a za 2.24 `PARAGRAPH_STYLES_INVALID`, `PARAGRAPH_STYLE_ID_INVALID`, `PARAGRAPH_STYLE_NAME_INVALID`, `PARAGRAPH_STYLE_MARKS_INVALID`, `PARAGRAPH_STYLE_INVALID`, a za 2.25 i 2.26 `TABLE_LINE_STYLE_INVALID`, `TABLE_NOTE_INVALID`, a za 2.27 `FORMULA_MACROS_INVALID`, `FORMULA_MACRO_NAME_INVALID`, `FORMULA_MACRO_ARGS_INVALID`, `FORMULA_MACRO_BODY_INVALID`, a za 2.28 `IMAGE_GROUP_INVALID`, a za 2.29 `HEADING_APPENDIX_INVALID`, a za 2.30 `TABLE_CELL_FORMULAS_INVALID`, a za 2.31 `CODE_HIGHLIGHT_INVALID`, `CODE_ORIGIN_INVALID`, `CODE_ROLE_INVALID`, a za 2.7.1 `IMAGE_USAGE_RIGHT_INVALID`, a za 2.7.2 `IMAGE_LICENSE_INVALID`, a za tabulatore iz 2.18 `LAYOUT_TAB_STOPS_INVALID`, a za 2.38 `BIBLIOGRAPHY_GROUPS_INVALID`. Nove oznake (odjeljak 3) koriste postojeće šifre oznaka.
- Polja iz odjeljaka 2.4 do 2.7 dodana su u v5 naknadno, bez nove verzije sheme: sva su neobavezna, pa svaki ranije valjan dokument v5 ostaje valjan s istim bajtovima i hashem.

## 2. Nova polja

### 2.1 Poravnanje odlomka (`align`)

```json
{ "align": "center", "children": [], "id": "…", "type": "paragraph" }
```

- Neobavezno polje na `paragraph`, na gornjoj razini i u okviru (`box`). Vrijednost je jedna od `"left"`, `"center"`, `"right"`, `"justify"` (`PARAGRAPH_ALIGNMENTS`). Odsutno znači `"left"`.
- Sve drugo daje `PARAGRAPH_ALIGN_INVALID`: `"LEFT"`, `"centre"`, `""`, `null`, broj, niz, objekt. Na drugom bloku (naslov, stavka, citat, blok koda) je `UNKNOWN_FIELD`.

### 2.2 Uvlaka odlomka (`indent`)

```json
{ "children": [], "id": "…", "indent": 2, "type": "paragraph" }
```

- Neobavezno polje na `paragraph`, na gornjoj razini i u okviru. JSON cijeli broj od `0` do `5` (`MAX_PARAGRAPH_INDENT`). Odsutno znači `0`.
- Sve drugo daje `PARAGRAPH_INDENT_INVALID`: `-1`, `6`, `1.5`, `-0`, `"1"`, `null`, `true`. Na drugom bloku je `UNKNOWN_FIELD`.

**Odsutno nije jednako zadanom.** `align: "left"` i `indent: 0` su valjani i ostaju zapisani kako su poslani, pa isti prikaz ima dva zapisa: s poljem i bez njega. To su različiti zapisi s različitim hashem. Validator, normalizacija i replay polje ne dodaju i ne brišu, a `documentsEqual` i `contentEqual` odlomak s `align: "left"` (ili `indent: 0`) i odlomak bez polja **ne smatraju jednakima**. Isto pravilo vrijedi za `level: 0` od ugovora v4 (odjeljak 2.3). Izbor ugovora, kao u v4; klijent zadanu vrijednost ipak ne piše (odjeljak „Za klijenta”).

### 2.3 Razina stavke popisa (`level`)

Polje iz ugovora v4, odjeljak 2.3, s proširenim rasponom: JSON cijeli broj od `0` do `8` (`LIST_LEVELS = 9` razina). Sve ostalo (`-1`, `9`, `1.5`, `-0`, `"1"`, `null`, `true`) daje `LIST_LEVEL_INVALID`, a na drugom bloku `UNKNOWN_FIELD`. U v4 granica ostaje `2`. Numeriranje po razini i oznake prve tri razine kao u v4; oznake razina 3 do 8 određuje PR 3 (izvoz) i prikaz. Oznaka po razini vrijedi dok stavka nema `listStyle` (2.16).

### 2.4 Opis slike (`alt`)

```json
{
  "align": "left",
  "alt": "Stupčasti grafikon: udio kućanstava po gradovima",
  "id": "…",
  "landscape": false,
  "type": "image",
  "widthPercent": 60
}
```

- Neobavezno polje na `image`: zamjenski tekst za čitač zaslona. Uredan tekst od 1 do 500 kodnih točaka (`MAX_IMAGE_ALT_CODE_POINTS`), po istim pravilima kao `title` (ugovor v4, odjeljak 5). Sve drugo daje `IMAGE_ALT_INVALID`: `""`, razmak na rubu, prijelom retka, `null`, broj.
- Neovisan je o `title` (natpis koji se vidi) i o privitku. Odsutno znači da opisa nema; klijent tada ne izmišlja opis. Ukrasna slika bez opisa nema poseban zapis (poznata granica).

### 2.5 Širine stupaca (`columnWidths`)

```json
{
  "columnWidths": [40, 180, 80],
  "header": true,
  "id": "…",
  "landscape": false,
  "rows": [["Rb.", "Grad", "Udio"]],
  "stripes": false,
  "type": "table"
}
```

- Neobavezno polje na `table`: niz s točno jednim JSON cijelim brojem po stupcu. Stupac jednake širine je `100` (`COLUMN_WIDTH_UNIT`), pa je zbroj uvijek `100 × broj stupaca`, a nijedna širina nije manja od `10` (`MIN_COLUMN_WIDTH`). Udio stupca u širini tablice je `širina / zbroj`.
- Sve drugo daje `TABLE_COLUMN_WIDTHS_INVALID` na polju: krivi broj elemenata, drugi zbroj, `9`, `99.5`, `"100"`, `null`. Kad je `rows` nevaljan, širine se ne provjeravaju (kao `merges` i `cellFills`).
- Odsutno znači jednake širine. `[100, 100, 100]` je valjan i ostaje zapisan, a po odjeljku 2.2 nije jednak odsutnom polju.
- Dodavanje ili brisanje stupca mijenja `rows` i `columnWidths` u istom koraku (atom se mijenja cijeli), inače se korak odbija.
- Jedna ljestvica s fiksnim zbrojem je izbor ugovora: isti omjer nema dva zapisa (`[1, 2]` i `[2, 4]`), a editor već računa u tim jedinicama. Editor smije imati veći najmanji stupac od poslužitelja.

### 2.6 Tekst oko slike (`wrap`)

```json
{
  "align": "right",
  "id": "…",
  "landscape": false,
  "type": "image",
  "widthPercent": 40,
  "wrap": true
}
```

- Neobavezno polje na `image`; jedina vrijednost je `true`. Tekst koji slijedi teče uz sliku, a stranu određuje postojeći `align`: `left` je slika lijevo i tekst desno, `right` obrnuto. Odsutno znači da tekst ne teče uz sliku.
- `IMAGE_WRAP_INVALID` daje svaka druga vrijednost (`false`, `null`, `"left"`) te `true` uz `align: "center"` ili `landscape: true`: uz sliku u sredini i na položenoj stranici nema teksta. Klijent koji sliku stavlja u sredinu ili na položenu stranicu u istom koraku izostavlja `wrap`.
- Izbor ugovora: strana se ne zapisuje drugi put, pa `wrap` i `align` ne mogu proturječiti; `false` bi bio drugi zapis odsutnog polja.
- `widthPercent` ne ograničava `wrap`. Kad je slika preširoka za tekst uz nju ili je zaslon uzak, prikaz i izvoz smiju je pokazati bez teksta sa strane; dokument se zbog toga ne mijenja.

### 2.7 Izvor grafikona (`chartSource`)

```json
{
  "align": "center",
  "chartSource": {
    "kind": "bar",
    "tableId": "33333333-3333-4333-8333-333333333333",
    "tableSha256": "89feaefa74bac9d7825b8b89ba13409dbcea24e72ff50e20b2e051282784561c"
  },
  "id": "…",
  "landscape": false,
  "type": "image",
  "widthPercent": 90
}
```

- Neobavezno polje na `image` nacrtanoj iz tablice istog rada. Zatvoren objekt s tri obavezna i dva neobavezna polja:

| Polje          | Pravilo                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| `kind`         | `"bar"`, `"line"`, `"scatter"` ili `"pie"` (`CHART_KINDS`)                                                    |
| `tableId`      | `id` tablice, UUID v4 malim slovima, u obliku `targetId` unakrsne poveznice (ugovor v3, odjeljak 3.4)         |
| `tableSha256`  | 64 mala heksadekadska znaka: SHA-256 JCS-a objekta `{"header": …, "rows": …}` tablice u trenutku crtanja      |
| `errorColumns` | neobavezno: indeksi stupaca tablice (od `0`, različiti, barem jedan) s pogreškama, redom po nizu; ne uz `pie` |
| `regression`   | neobavezno, samo uz `scatter`: `"linear"`                                                                     |

- Polje koje nedostaje ili nije valjano daje `IMAGE_CHART_SOURCE_INVALID` na `chartSource`, a višak ključa `UNKNOWN_FIELD`.
- **Kad se tablica promijeni.** Klijent iz sadašnje tablice s tim `id` računa isti hash; različit hash znači da su se podaci promijenili i da smije ponuditi osvježavanje. Naslov, boje, pruge, spajanja i širine nisu u hashu, jer ne mijenjaju grafikon.
- Poslužitelj **ne** provjerava postoji li tablica ni slaže li se hash: promijenjena ili obrisana tablica je stanje koje polje treba pokazati, a ne pogreška dokumenta. `chartSource` nije dokaz podrijetla slike i ne ulazi ni u kakvu tvrdnju o radu.
- Izvor se ne prikazuje u tekstu; vidljivi „Izvor: …” ostaje `source`.
- **Vrste.** `bar` su stupci, `line` linija, `scatter` točke (raspršeni grafikon), a `pie` krug. Prve dvije vrste vrijede od početka polja, `scatter` i `pie` od ugovora API-ja 1.527.0. Stupce pogrešaka i pravac regresije nose `errorColumns` i `regression` od ugovora 1.597.0; crta ih klijent, a tekstualni opis ulazi u `alt`. Poslužitelj ne provjerava postoje li ti stupci u tablici.
- **Podaci koji ne pristaju vrsti.** Grafikon crta klijent, pa prije crtanja on provjerava podatke, i kad ne pristaju, sliku ne crta nego kaže zašto i u kojem retku:
  - `scatter`: prvi stupac i barem još jedan su brojevi (x i y), s barem dvije potpune točke. Redak bez broja nije točka na nuli; ne crta se, a klijent kaže koliko je redaka izostavio.
  - `pie`: točno jedan stupac brojeva, bez praznih i negativnih vrijednosti, sa zbrojem većim od nule.
- Tablica koja se poslije promijeni tako da vrsti više ne pristaje ne čini dokument nevaljanim; vrijedi točka o promijenjenoj tablici.
- Izvoz piše sliku iz privitka bez obzira na vrstu, pa su za sve četiri vrste bajtovi isti kao za sliku bez `chartSource`.

#### 2.7.1 Pravo uporabe slike (`usageRight`)

- Neobavezno polje na `image`: `own`, `licence`, `permission` ili `publicDomain`; slobodnog teksta nema (OC-343). Sve drugo, i `null`, daje `IMAGE_USAGE_RIGHT_INVALID`.
- To je studentova izjava; poslužitelj je ne provjerava, ne ulazi ni u kakvu tvrdnju o radu i izvoz je ne piše.

#### 2.7.2 Licencija slike (`license`)

- Neobavezno polje na `image`: tekst od 1 do 100 znakova (`MAX_IMAGE_LICENSE_CODE_POINTS`) po istom pravilu kao `source` (bez nedopuštenih znakova i bez bjeline na krajevima); bez licencije polje se ne zapisuje. Sve drugo, i `null`, daje `IMAGE_LICENSE_INVALID`.
- To je studentov tekst; poslužitelj ga ne provjerava. Izvoz ga piše u potpisu slike, iza izvora (`Izvor: …; Licencija: …`), ili sam kad izvora nema.

### 2.8 Širina tablice (`widthPercent`)

- Neobavezno polje na `table`: JSON cijeli broj od `20` (`MIN_TABLE_WIDTH_PERCENT`) do `99`, postotak širine teksta. Odsutno znači da je tablica široka kao tekst; `100` se ne zapisuje i odbija se.
- Svaki stupac mora zauzeti barem `5` posto širine teksta (`MIN_TABLE_COLUMN_PERCENT`), kad se širina tablice i širina stupca (2.5) uzmu zajedno: `najuži stupac × widthPercent ≥ 5 × 100 × broj stupaca`, gdje je najuži stupac bez `columnWidths` jednak `100`. Inače je greška na `widthPercent`. Tablica bez `widthPercent` drži se samo granice iz 2.5, pa svaki raniji dokument ostaje valjan.
- Klijent istu provjeru radi dok korisnik vuče rub i ondje stane. Kad dodavanje stupca prijeđe granicu, klijent u istom koraku proširi tablicu.
- Sve drugo daje `TABLE_WIDTH_INVALID`.

### 2.9 Položaj tablice (`align`)

- Neobavezno polje na `table`: `center` ili `right`, samo uz `widthPercent`. Odsutno znači lijevo; `left` se ne zapisuje i odbija se. Tablica široka kao tekst nema drugi položaj, pa klijent koji ukloni `widthPercent` u istom koraku ukloni i `align`.
- Sve drugo daje `TABLE_ALIGN_INVALID`.

### 2.10 Visina redaka (`rowHeights`)

- Neobavezno polje na `table`: točno jedan JSON cijeli broj po retku, od `0` do `400` tipografskih točaka (`MAX_ROW_HEIGHT_PT`). To je najmanja visina: redak uvijek raste s tekstom, a `0` znači visinu prema tekstu. Niz samih nula ne zapisuje se i odbija se.
- Sve drugo daje `TABLE_ROW_HEIGHTS_INVALID`.

### 2.11 Poravnanje stupaca (`columnAligns`)

- Neobavezno polje na `table`: točno jedna od vrijednosti `left`, `center` ili `right` po stupcu, i za zaglavlje. Spojena ćelija uzima poravnanje svojeg prvog stupca. Niz samih `left` ne zapisuje se i odbija se.
- Sve drugo daje `TABLE_COLUMN_ALIGNS_INVALID`.

### 2.12 Nepotpun izvor i zajednička polja izvora

```json
{ "doi": "10.1234/primjer", "id": "…", "title": "Naslov", "type": "book" }
```

- Obavezni su samo `id`, `type` i `title`. Svako drugo polje smije nedostajati. Prazan tekst, prazan niz i `null` nisu odsutno polje nego pogreška, kao u v4.
- **Potpun izvor** ima sva polja koja v4 traži za njegovu vrstu: `authors`, `year`, `title` i polja vrste. Kojih nema, vraća `missingSourceFields`. Oznaka „nepotpun” uvijek se izvodi iz toga i **ne sprema se**: polje poput `incomplete` je `UNKNOWN_FIELD`.
- Svaka vrsta prima još:

| Polje        | Vrijednost                                                          | Šifra                       |
| ------------ | ------------------------------------------------------------------- | --------------------------- |
| `accessed`   | datum `YYYY-MM-DD`, kao u v4                                        | `SOURCE_ACCESSED_INVALID`   |
| `doi`        | `10.…/…`, mala slova, ispisivi ASCII, do 300 znakova, bez poveznice | `SOURCE_DOI_INVALID`        |
| `isbn`       | 10 ili 13 znamenki bez crtica, s ispravnom kontrolnom               | `SOURCE_ISBN_INVALID`       |
| `edition`    | tekst do 100 kodnih točaka                                          | `SOURCE_FIELD_INVALID`      |
| `series`     | tekst do 300 kodnih točaka                                          | `SOURCE_FIELD_INVALID`      |
| `pages`      | tekst do 50 kodnih točaka, kao u v4                                 | `SOURCE_FIELD_INVALID`      |
| `translator` | 1 do 20 osoba u obliku `editors`; ustanova nije prevoditelj         | `SOURCE_TRANSLATOR_INVALID` |

- **Arhivska poveznica.** `archiveUrl` je adresa sačuvane kopije u mrežnoj arhivi. Imaju je vrste koje imaju `url`: `web` i dodane vrste iz 2.12.1; na `book`, `article` i `chapter` je `UNKNOWN_FIELD`. Vrijednost počinje s `https://`, zatim ide ime poslužitelja malim slovima s barem jednom točkom, bez korisnika, porta i IP adrese, pa ništa ili `/` i ispisivi ASCII, ukupno do 2048 znakova; inače `SOURCE_ARCHIVE_URL_INVALID`. Nije obavezna i ne mijenja potpunost. Poslužitelj provjerava samo zapis i adresu nikad ne otvara. Ne ispisuje se u popisu literature ni u izvezenoj datoteci izvora.
- **Upis arhivske poveznice je zatvoren** dok je WEB validator ne čita (`SOURCE_FIELDS_NOT_WRITTEN`), po istom pravilu koje vrijedi i za novu vrstu u 2.12.1. Poslužitelj je čita, provjerava i ponavlja. U novom stanju rada odbija je 422 `invalid_document`, odnosno ishod `invalid`, a popis izvora rada 422. Zato je nijedan odgovor još ne sadrži.
- DOI i ISBN imaju isti zapis kao u biblioteci izvora. `url` ostaje polje mrežne stranice, a polje druge vrste je `UNKNOWN_FIELD`.
- Izvor koji vrijedi u v4 vrijedi u v5 s istim bajtovima. Radovi, pravila i hashovi v2 do v4 se ne mijenjaju: ondje je nepotpun izvor i dalje `SOURCE_FIELD_MISSING`, a novo polje `UNKNOWN_FIELD`.
- **Ispis (izbor ugovora).** Nepotpun izvor ostaje u tekstu i u popisu. Dio kojeg nema izostavlja se, ništa se ne izmišlja, a na kraju stavke stoji `[nepotpuno]`. Bez autora stavka počinje naslovom, a naslov stoji i u navodu (norma se u navodu imenuje oznakom, kad je ima). Bez godine u navodu stoji oznaka na mjestu godine, a slovo uz godinu (a, b) se ne dodjeljuje.

#### 2.12.1 Dodane vrste izvora

```json
{
  "caseNumber": "Primjer-1/2020",
  "court": "Sud Primjer",
  "decisionDate": "2020-02-29",
  "id": "…",
  "title": "Odluka",
  "type": "caseLaw"
}
```

Uz `book`, `article`, `chapter` i `web` izvor v5 smije imati još jedanaest vrsta. Obavezni su i dalje samo `id`, `type` i `title`. Izvor je nepotpun kad mu nedostaje polje iz stupca „Traži se”; vrsta s crticom nikad nije nepotpuna.

| `type`        | Građa                     | Traži se                              | Ostala polja vrste                   |
| ------------- | ------------------------- | ------------------------------------- | ------------------------------------ |
| `thesis`      | završni ili doktorski rad | `authors`, `year`, `institution`      | `place`, `thesisKind`                |
| `legislation` | propis                    | `gazette`                             | `gazetteIssue`, `celex`, `eli`       |
| `caseLaw`     | sudska odluka             | `court`, `caseNumber`, `decisionDate` | `ecli`                               |
| `archival`    | arhivsko gradivo          | –                                     | `archive`, `collection`, `signature` |
| `standard`    | norma                     | `standardNumber`                      | `publisher`                          |
| `patent`      | patent                    | –                                     | `patentNumber`, `office`             |
| `dataset`     | skup podataka             | –                                     | `repository`, `version`              |
| `software`    | računalni program         | –                                     | `publisher`, `version`               |
| `interview`   | razgovor                  | –                                     | `interviewer`, `interviewDate`       |
| `artwork`     | umjetničko djelo          | –                                     | `medium`, `holder`                   |
| `audiovisual` | audiovizualna građa       | –                                     | `medium`, `publisher`, `duration`    |

- Svaka dodana vrsta prima i `authors`, `year`, `url` te zajednička polja iz 2.12. Na `book`, `article` i `chapter` `url` je i dalje `UNKNOWN_FIELD`, kao i polje druge vrste.
- Tekst je kao u v4 (bez praznog ruba, u kodnim točkama), inače `SOURCE_FIELD_INVALID`: do 300 `institution`, `gazette`, `court`, `archive`, `collection`, `office`, `repository`, `holder`; do 200 `medium`; do 100 `gazetteIssue`, `caseNumber`, `signature`, `standardNumber`, `patentNumber`, `version`, `duration`. `place` i `publisher` imaju granice iz v4.

| Polje                           | Vrijednost                                                                                | Šifra                        |
| ------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------- |
| `thesisKind`                    | `undergraduate`, `graduate`, `specialist`, `doctoral`                                     | `SOURCE_FIELD_INVALID`       |
| `celex`                         | znamenka, `C` ili `E`, četiri znamenke, slovo ili `/`, pa do 30 znakova `0-9 A-Z ( ) / -` | `SOURCE_FIELD_INVALID`       |
| `eli`                           | `/eli/…` ili `http(s)://…/eli/…`, ispisivi ASCII, do granice `url`                        | `SOURCE_FIELD_INVALID`       |
| `ecli`                          | `ECLI:HR:SUD:GODINA:OZNAKA`, velika slova                                                 | `SOURCE_FIELD_INVALID`       |
| `decisionDate`, `interviewDate` | postojeći datum `YYYY-MM-DD`                                                              | `SOURCE_DATE_INVALID`        |
| `interviewer`                   | 1 do 20 osoba u obliku `editors`                                                          | `SOURCE_INTERVIEWER_INVALID` |

- `caseNumber` je samo oznaka predmeta. Imena stranaka u izvor ne idu, a validator ih ne može prepoznati.
- Četiri stare vrste, njihovi bajtovi, hash i replay ostaju isti. U v2 do v4 dodana vrsta je `SOURCE_TYPE_INVALID`.
- **Upis je otvoren (ED-FAK-05-SRV).** Dodane vrste idu u rad kao i četiri stare, jer ih WEB validator čita. `SOURCE_TYPES_NOT_WRITTEN` je prazan; vrsta dodana kasnije ondje čeka dok je WEB ne pročita (`PUT /api/v1/live/{documentId}` 422 `invalid_document`, zapis evidencije ishod `invalid`). Vrsta koja je izašla s popisa natrag se ne vraća.
- **Ispis (izbor ugovora).** Nijedan stil u kodu nema pravilo za dodane vrste. Zato svi ispisuju iste dijelove istim redom, redom iz stupaca tablice, a `thesis` i `interview` počinju riječju vrste („diplomski rad”, „razgovor”). `SOURCE_TYPES_WITHOUT_STYLE_RULE` to javlja prikazu: ispis se ne smije nazvati ispisom po pravilu fakulteta ni stila. Vrsta koja godinu ne traži u navodu je nema i ne dobiva oznaku nepotpunog.

### 2.13 Navod više izvora

```json
{
  "also": [{ "locator": "2", "locatorKind": "chapter", "sourceId": "…" }],
  "locator": "3",
  "prefix": "usp.",
  "sourceId": "…",
  "type": "citation"
}
```

- Navod (`citation`), u tekstu i u `content` fusnote, zadržava polja iz v4 (`sourceId`, `locator`, `via`, `rq`) i prima još šest neobaveznih:

| Polje            | Vrijednost                                                                                                                                                                         | Šifra                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `locatorKind`    | `page`, `chapter`, `article`, `paragraph` ili `point` (stranica, poglavlje, članak, stavak, točka); traži `locator` bez razmaka na početku i kraju                                 | `CITATION_LOCATOR_KIND_INVALID`    |
| `prefix`         | tekst prije izvora, 1 do 200 kodnih točaka, bez razmaka na rubu i bez prijeloma retka                                                                                              | `CITATION_PREFIX_INVALID`          |
| `suffix`         | tekst poslije izvora, isto pravilo                                                                                                                                                 | `CITATION_SUFFIX_INVALID`          |
| `suppressAuthor` | samo `true`: autora već imenuje rečenica; `false` i `null` nisu odsutno polje                                                                                                      | `CITATION_SUPPRESS_AUTHOR_INVALID` |
| `purpose`        | `method`, `data`, `support`, `dispute` ili `background` (metoda, podaci, potpora, osporavanje, pozadina): čemu izvor služi, kako je rekao student; bez polja student to nije rekao | `CITATION_PURPOSE_INVALID`         |
| `also`           | 1 do 19 daljnjih izvora istog navoda                                                                                                                                               | `CITATION_ALSO_INVALID`            |

- Član niza `also` je izvor sa `sourceId` i neobaveznim `locator`, `locatorKind`, `prefix`, `purpose`, `suffix`, `suppressAuthor` i `via`, po istim pravilima. `type`, `rq` i ugniježđeni `also` su `UNKNOWN_FIELD`. `rq` vrijedi za cijeli navod.
- Redoslijed izvora je onaj koji je student zapisao; ispis ga ne mijenja. Isti izvor smije stajati više puta (npr. dva mjesta u istoj knjizi).
- Navod jednog izvora bez novih polja ima iste bajtove kao u v4. Radovi i hashovi v2 do v4 se ne mijenjaju: ondje je svako novo polje `UNKNOWN_FIELD`.
- `sourceId` koji nije u `sources` ostaje valjan, kao u v4, i za član niza `also`. U popis literature ulazi svaki imenovani izvor.
- Zakoni i presude nisu dio ovog odjeljka (zaseban zadatak).

- `purpose` je dobrovoljan i pripada izvoru, ne cijelom navodu, pa svaki član niza `also` može imati svoj. Poslužitelj ga ne izvodi iz teksta i ne ocjenjuje. Vidi se u dokumentu i u reprodukciji, a ispis navoda, popis literature i izvoz ga ne pišu.

**Ispis (izbor ugovora).** Svi izvori jednog navoda stoje u jednoj zagradi stila, odvojeni s `; `. `prefix` stoji ispred izvora uz razmak, a `suffix` iza njega uz zarez:

| Stil      | Primjer                                                                |
| --------- | ---------------------------------------------------------------------- |
| FPZG      | `(usp. Alfa, 2020: 3; Beta, 1999: pogl. 2; 2020: čl. 5, bilj. 4)`      |
| APA       | `(usp. Alfa, 2020, str. 3; Beta, 1999, pogl. 2; 2020, čl. 5, bilj. 4)` |
| Chicago   | `(usp. Alfa 2020, 3; Beta 1999, pogl. 2; 2020, čl. 5, bilj. 4)`        |
| IEEE      | `[usp. 1, str. 3; 2, pogl. 2; 1, čl. 5, bilj. 4]`                      |
| Vancouver | `(usp. 1, str. 3; 2, pogl. 2; 1, čl. 5, bilj. 4)`                      |
| Fusnote   | jedna fusnota, izvori odvojeni s `; `, točka na kraju                  |

- `page` se ispisuje kao mjesto bez vrste. Ostale vrste imaju kraticu `pogl.`, `čl.`, `st.` i `t.` umjesto kratice stranice; ako mjesto već počinje tom kraticom, ne ponavlja se.
- `suppressAuthor` u stilovima autor–godina izostavlja autora (ili naslov koji ga zamjenjuje). U brojčanim stilovima i u fusnotama ne mijenja ništa.
- `Ibid.` se piše samo za jedan izvor bez `via` i `prefix`, i nikad nakon fusnote s više izvora, s `via` ili s `prefix`.
- Izvor kojeg nema u popisu pokazuje svoju oznaku na svojem mjestu, bez teksta prije i poslije; ostali se ispisuju.

### 2.14 Okomiti položaj teksta (`verticalAlign`)

- Neobavezno polje na `table`: `center` ili `bottom`, za sve ćelije. Odsutno znači gore; `top` se ne zapisuje i odbija se.
- Sve drugo daje `TABLE_VERTICAL_ALIGN_INVALID`.

### 2.15 Poravnanje pojedine ćelije (`cellAligns`)

```json
{ "cellAligns": [{ "column": 1, "horizontal": "center", "row": 0, "vertical": "bottom" }] }
```

- Neobavezno polje na `table`: neprazan popis iznimaka, strogo uzlazno po (`row`, `column`), kao `cellFills`. Svaka ima `row`, `column` i barem jedno od `horizontal` (`left`, `center`, `right`) i `vertical` (`top`, `center`, `bottom`).
- Vrijedi redom: ćelija, pa stupac (2.11) odnosno tablica (2.14), pa zadano (lijevo, gore). Izostavljeno poravnanje prati stupac ili tablicu.
- **Iznimka od pravila „jedan izgled, jedan zapis”:** ćelija smije navesti i ono što već kažu njezin stupac ili tablica. To znači da ih više ne prati, pa promjena stupca ili tablice nikad ne ruši korak. Isti izgled tako može imati dva zapisa i dva hasha; usporedba verzija gleda zapis, ne izgled.
- Ćelija izvan tablice, pokrivena spajanjem, navedena dvaput ili bez reda, bez ijednog poravnanja i s nepoznatom vrijednošću (i `null`) daje `TABLE_CELL_ALIGNS_INVALID`; višak ključa daje `UNKNOWN_FIELD`.

Klijent iznimku vodi sa svojom ćelijom, u istom koraku u kojem mijenja tablicu. Poslužitelj ne može vidjeti da je iznimka ostala na staroj koordinati, pa ovo ispunjava klijent:

- **Spajanje:** ostaje iznimka gornje lijeve ćelije; iznimke ćelija koje spajanje pokrije brišu se.
- **Razdvajanje:** iznimka ostaje gornjoj lijevoj ćeliji, ostale prate stupac i tablicu.
- **Brisanje prvog retka ili stupca spojene ćelije:** iznimka prelazi na novu gornju lijevu ćeliju, kao tekst i ispuna. Spojena ćelija bez iznimke uzima poravnanje svojeg novog prvog stupca (2.11); ta je promjena izgleda namjerna.
- **Umetanje:** novi redak ili stupac preuzima iznimke retka ili stupca uz koji je umetnut; ispred prvog od dosadašnjeg prvog, iza zadnjeg od zadnjeg. Redak umetnut ispod zaglavlja preuzima ih od prvog retka ispod zaglavlja, a kad takvog nema, nema iznimaka. Kad je susjedna ćelija pokrivena, vrijedi iznimka ćelije koja je pokriva. Nova ćelija koju spajanje pokriva (umetanje unutar spojene ćelije samo je širi) ne dobiva iznimku. Novi stupac dobiva i svoj član u `columnAligns`.
- **Premještanje i brisanje:** iznimka ide sa svojim retkom ili stupcem, odnosno nestaje s njim.
- **Zadnja iznimka:** kad nestane, nestaje i polje; prazan popis se odbija.
- **Cijela tablica:** poravnanje svih ćelija zapisuje se u `verticalAlign` i `columnAligns`, a iznimke koje time postaju suvišne brišu se.

Za 2.8 do 2.11, 2.14 i 2.15 vrijedi: kad je `rows` nevaljan, polja se ne provjeravaju; dodavanje, brisanje ili premještanje retka ili stupca mijenja `rows` i pripadni niz u istom koraku, inače se korak odbija. Ako fakultet propisuje položaj ili poravnanje, to javlja provjera rada; dokument se zbog toga ne mijenja sam.

### 2.16 Oblik oznake popisa (`listStyle`)

```json
{ "children": [], "id": "…", "listStyle": "decimalParen", "type": "orderedItem" }
```

- Neobavezno polje na `orderedItem` i `bulletItem`, na svakoj razini. Odsutno znači oznaku po razini, kao dosad.
- Na `orderedItem` (`ORDERED_LIST_STYLES`): `decimalDot` (1.), `decimalParen` (`1)`), `lowerLetterParen` (`a)`), `upperLetterDot` (A.), `lowerRomanDot` (i.), `upperRomanDot` (I.), `lowerRomanParens` (`(i)`), `decimalMultilevel` (1.1).
- `decimalMultilevel` ispisuje brojeve svih viših razina i svoj, uvijek arapske, odvojene točkom i bez točke na kraju: 1, 1.1, 1.1.1. Brojevi viših razina su oni koje te stavke imaju, i kad je njihov oblik drugi (ispod C. stoji 3.1). Preskočena razina broji se kao 1.
- Na `bulletItem` (`BULLET_LIST_STYLES`): `disc` (•), `circle` (◦), `square` (▪), `dash` (–).
- Sve drugo daje `LIST_STYLE_INVALID`: oblik druge vrste stavke, nepoznata riječ, `""`, `null`, broj. Na drugom bloku i u v1 do v4 je `UNKNOWN_FIELD`.
- Oblik vrijedi samo za oznaku svoje stavke. Ne mijenja brojenje i ne započinje novi popis: stavke 1., 2) i C. zaredom su jedan popis. Zato klijent oblik cijelog popisa zapisuje na svaku njegovu stavku te razine.
- Oblik koji je jednak zadanom za razinu ostaje zapisan kako je poslan (odjeljak 2.2, „Odsutno nije jednako zadanom”).

### 2.17 Početni broj popisa (`start`)

```json
{ "children": [], "id": "…", "start": 5, "type": "orderedItem" }
```

- Neobavezno polje samo na `orderedItem`: JSON cijeli broj od `1` do `32767` (`MAX_LIST_START`). Sve drugo (`0`, `-1`, `1.5`, `32768`, `"5"`, `null`) daje `LIST_START_INVALID`. Na `bulletItem`, drugom bloku i u v1 do v4 je `UNKNOWN_FIELD`.
- **Značenje:** na ovoj stavci počinje novi popis i ona ima taj broj; sljedeće stavke iste razine broje od njega dalje. `start: 1` zato odvaja dva popisa koja stoje jedan do drugoga. Odsutno znači brojenje kao dosad: nastavak popisa, odnosno 1 na njegovu početku.
- **Podrazina** počinje ispočetka ispod svake nove stavke više razine, osim ako njezina prva stavka ima svoj `start`. `start` više razine ne prenosi se na podrazinu.
- Broj je uvijek broj, i kad ga oblik ispisuje slovom ili rimski: `start: 3` uz `lowerLetterParen` je c).
- **Najveći broj:** iza stavke 32767 sljedeća stavka iste razine ima broj 1, pa nijedna stavka ne prelazi granicu.
- **Ograničena duljina oznake:** slova idu a do z, pa aa, bb i tako do 30 puta z (broj 780), a zatim ispočetka od a. Oznaka tako ima najviše 31 znak, koliko prima Word ([MS-OI29500, 17.9.11](https://learn.microsoft.com/en-us/openspecs/office_standards/ms-oi29500/74f54646-dbe0-40ea-90c9-5ec70107e91d)). Ponovni početak je izbor ugovora i isti je u svim izvozima. Broj stavke se ne mijenja: ako iduća stavka ima brojčani oblik, nastavlja od njega.

### 2.18 Oblikovanje odlomka (`layout`)

```json
{
  "children": [],
  "id": "…",
  "layout": {
    "border": { "color": "blue", "sides": ["top", "bottom"], "style": "single", "width": 4 },
    "firstLineIndent": 709,
    "keepWithNext": true,
    "lineSpacing": 150,
    "shading": "grey",
    "spaceAfter": 120
  },
  "type": "paragraph"
}
```

- Neobavezno polje na `paragraph` (i u okviru), `heading`, `bulletItem`, `orderedItem` i `quote`. Na drugom bloku i u v1 do v4 je `UNKNOWN_FIELD`.
- Zatvoren objekt s barem jednim ključem. Prazan objekt, `null` i sve što nije objekt daje `LAYOUT_INVALID`, nepoznat ključ `UNKNOWN_FIELD`, a nevaljana vrijednost `LAYOUT_VALUE_INVALID` na svom ključu.

| Ključ                       | Vrijednost                | Značenje                                                                       |
| --------------------------- | ------------------------- | ------------------------------------------------------------------------------ |
| `lineSpacing`               | cijeli broj 50 do 500     | prored u postocima jednostrukog; 150 je 1,5                                    |
| `spaceBefore`, `spaceAfter` | cijeli broj 0 do 2880     | razmak prije i poslije odlomka u dvadesetinama točke (240 je 12 pt)            |
| `firstLineIndent`           | cijeli broj -2835 do 2835 | prvi redak u dvadesetinama točke (567 je 1 cm); negativan broj je viseći redak |
| `border`                    | objekt, niže              | okvir odlomka                                                                  |
| `shading`                   | ime boje                  | pozadina odlomka                                                               |
| `keepTogether`              | `true` ili `false`        | odlomak se ne lomi između stranica                                             |
| `keepWithNext`              | `true` ili `false`        | odlomak ostaje na stranici sa sljedećim                                        |
| `pageBreakBefore`           | `true` ili `false`        | odlomak počinje na novoj stranici                                              |
| `widowControl`              | `true` ili `false`        | na stranici ne ostaje sam prvi ni sam zadnji redak odlomka                     |
| `tabStops`                  | niz, niže                 | mjesta na kojima staje tabulator                                               |

- **Odsutno znači „kako određuje profil fakulteta ili zadani izgled”**, ne određenu vrijednost. Zato je i `false` stvarna vrijednost (student je isključio ono što bi profil uključio), a odsutan ključ nije jednak nijednoj vrijednosti. Poslužitelj ne dopisuje nijedan ključ.
- **`border`** ima točno `sides`, `style`, `width` i neobavezno `color`. `sides` je neprazan niz bez ponavljanja, uvijek redom `top`, `right`, `bottom`, `left`; `style` je `single`, `double`, `dotted` ili `dashed`; `width` je cijeli broj 2 do 48 u osminama točke (4 je 0,5 pt); `color` je ime boje, a odsutno znači boju teksta. Nevaljan dio daje `LAYOUT_BORDER_INVALID` na svom ključu, višak ključa `UNKNOWN_FIELD`.
- **`tabStops`** je niz od 1 do 20 mjesta (`MAX_TAB_STOPS`), npr. `{ "align": "right", "leader": "dots", "position": 9072 }`. `position` je cijeli broj 1 do 31 680 u dvadesetinama točke od lijeve margine (ne od uvlake) i u nizu strogo raste; `align` je `left`, `center`, `right` ili `decimal`; `leader` je neobavezna linija do tog mjesta: `dots`, `dashes` ili `line`. Nevaljan dio daje `LAYOUT_TAB_STOPS_INVALID` na svom mjestu, višak ključa `UNKNOWN_FIELD`. Niz odlomka zamjenjuje sva mjesta iz stila. Sam tabulator je znak `\t` u tekstu.
- **Boje su zatvoren popis imena** (`DOCUMENT_COLORS`): `yellow`, `orange`, `red`, `pink`, `purple`, `blue`, `lightBlue`, `teal`, `green`, `lime`, `brown`, `gold`, `grey`. Svako ime ima dvije nijanse, za tekst i crte (`text`) i za pozadinu (`fill`), objavljene u datoteci konstanti (`colors`). Dokument nosi samo ime: heksadecimalni zapis se odbija.
- Granice i jedinice su izbor ugovora: cijeli brojevi u jedinicama Worda, pa se vrijednost u izvozu i uvozu ne zaokružuje.

### 2.19 Vlastiti znak popisa (`marker`)

```json
{ "children": [], "id": "…", "marker": "✓", "type": "bulletItem" }
```

- Neobavezno polje samo na `bulletItem`: točno jedan vidljiv znak (jedna kodna točka vrste slovo, broj, interpunkcija ili simbol). Prazan tekst, razmak, više znakova, kontrolni i spojni znak, znak privatnog područja i sve što nije tekst daje `LIST_MARKER_INVALID`. Na drugom bloku i u v1 do v4 je `UNKNOWN_FIELD`.
- Vrijedi samo za oznaku svoje stavke, kao `listStyle` (2.16), i ima prednost pred njim.

### 2.20 Popis zadataka (`checked`)

```json
{ "checked": false, "children": [], "id": "…", "type": "bulletItem" }
```

- Neobavezno polje samo na `bulletItem`: `true` je označen, a `false` prazan kvadratić. Zato `false` nije isto što i odsutno, koje znači običnu stavku. Sve drugo daje `LIST_CHECKED_INVALID`, a na drugom bloku i u v1 do v4 `UNKNOWN_FIELD`.
- Redoslijed prednosti prikaza je `checked`, `marker`, `listStyle`. Polja smiju stajati zajedno, pa uklanjanje kvadratića vraća raniji znak.

### 2.21 Popis pojmova (`definition`)

```json
{ "children": [], "definition": "term", "id": "…", "type": "paragraph" }
```

- Neobavezno polje na `paragraph` (i u okviru): `term` je pojam, `description` njegov opis. Sve drugo daje `PARAGRAPH_DEFINITION_INVALID`, a na drugom bloku i u v1 do v4 `UNKNOWN_FIELD`.
- Popis čine uzastopni takvi odlomci. Redoslijed se ne provjerava: pojam bez opisa i opis bez pojma valjani su, jer nastaju tijekom pisanja. Uz polje smiju stajati sva ostala polja odlomka.

### 2.22 Odjeljak rada (`section`)

```json
{
  "children": [],
  "id": "…",
  "level": 1,
  "section": {
    "footers": { "default": { "center": [{ "type": "pageNumber" }] }, "first": {} },
    "gutter": 284,
    "headers": {
      "default": {
        "left": [{ "type": "chapter" }],
        "right": [{ "text": "Radni naslov", "type": "text" }]
      }
    },
    "orientation": "landscape",
    "pageNumbering": { "format": "decimal", "start": 1 }
  },
  "type": "heading"
}
```

- Neobavezno polje samo na `heading`, bilo koje razine. Na tom naslovu počinje novi odjeljak rada, na novoj stranici, i traje do sljedećeg naslova sa `section` ili do kraja rada. Na drugom bloku i u v1 do v4 je `UNKNOWN_FIELD`.
- Zatvoren objekt s barem jednim ključem. Prazan objekt, `null` i sve što nije objekt daje `SECTION_INVALID`, a nepoznat ključ na svakoj razini `UNKNOWN_FIELD`.

| Ključ                | Vrijednost                   | Značenje                                                |
| -------------------- | ---------------------------- | ------------------------------------------------------- |
| `headers`, `footers` | objekt, niže                 | zaglavlje i podnožje stranica odjeljka                  |
| `pageNumbering`      | `format`, neobavezno `start` | oblik broja stranice i broj prve stranice odjeljka      |
| `orientation`        | `portrait` ili `landscape`   | položaj papira                                          |
| `gutter`             | cijeli broj 0 do 2268        | dodatni rub za uvez u dvadesetinama točke (567 je 1 cm) |

- **Odsutan ključ nastavlja prethodni odjeljak**, a u prvom odjeljku i ispred njega vrijedi profil fakulteta. Poslužitelj ne dopisuje nijedan ključ i ne upisuje vrijednosti profila. `headers` i `footers` nasljeđuju se cijeli: odjeljak koji ih ima ne spaja ih s prethodnima.
- **`headers` i `footers`** imaju neobavezne ključeve `default`, `first` (prva stranica odjeljka) i `even` (parne stranice). Bez `first` ili `even` te stranice imaju `default`. Prazan objekt je prazno zaglavlje, pa `"first": {}` znači da ga prva stranica nema.
- Svaka od njih ima neobavezna mjesta `left`, `center` i `right`. Mjesto je neprazan niz od najviše 8 dijelova (`MAX_RUNNING_PARTS`): `{ "type": "text", "text": "…" }`, `{ "type": "chapter" }` (naslov poglavlja na toj stranici), `{ "type": "pageNumber" }` ili `{ "type": "pageCount" }` (broj stranica rada). Prazno mjesto se izostavlja.
- `text` je običan tekst jednog retka, 1 do 200 kodnih točaka, bez oznaka; razmak na rubu ostaje, npr. `"Stranica "` ispred broja. Nevaljan dio daje `SECTION_RUNNING_INVALID` na svom mjestu.
- **`pageNumbering`** ima `format` (`decimal`, `lowerRoman` ili `upperRoman`) i neobavezno `start`, cijeli broj 1 do 32767. Bez `start` brojenje se nastavlja iz prethodnog odjeljka. Nevaljana vrijednost njega, `orientation` i `gutter` daje `SECTION_VALUE_INVALID`.
- Tekst zaglavlja i podnožja nije tekst rada: ne ulazi u broj riječi, u podjelu na blokove ni u napisani tekst. Granice su izbor ugovora.

### 2.23 Prijelom retka (`hardBreak`)

`{ "type": "hardBreak" }` u `children` započinje novi redak u istom odlomku (Shift+Enter).

- Smije stajati u pet blokova iz odjeljka 2.18: `paragraph`, `heading`, `bulletItem`, `orderedItem` i `quote` (`HARD_BREAK_BLOCKS`), pa i u odlomku okvira. Mjesto i broj nisu ograničeni: može biti prvi, zadnji i više njih zaredom.
- Nema drugih ključeva ni oznaka; višak, i `marks: []`, daje `UNKNOWN_FIELD`. Podebljan tekst s obje strane ne mijenja prijelom.
- U bloku koda daje `CODE_CONTENT_INVALID` (ondje je novi redak dio koda), a u `content` fusnote `FOOTNOTE_CONTENT_INVALID`.
- Dva teksta s istim oznakama smiju stajati jedan do drugoga kad je između njih prijelom.
- U dokumentu v4 i ranije daje `INLINE_TYPE_INVALID`.

### 2.24 Stilovi odlomka (`paragraphStyles` i `style`)

`paragraphStyles` je neobavezno polje dokumenta: popis od 1 do 50 stilova (`MAX_PARAGRAPH_STYLES`) koje je student sam imenovao. Odlomak, i odlomak okvira, na stil upućuje poljem `style`.

```
{ "id": "77777777-7777-4777-8777-000000000001", "name": "Istaknuto", "align": "center", "indent": 1, "layout": { "spaceAfter": 120 }, "marks": ["bold"] }
```

- **`id`** je UUID v4 malim slovima, u popisu jednom; inače `PARAGRAPH_STYLE_ID_INVALID`.
- **`name`** ima 1 do 60 kodnih točaka (`MAX_PARAGRAPH_STYLE_NAME_CODE_POINTS`), bez razmaka na rubu, upravljačkih znakova, novog retka i znakova `\`, `;`, `,`, `{` i `}`, koje Word u imenu stila čita drukčije. Dva stila ne smiju imati isto ime ni kad se razlikuju samo velikim slovom ili zapisom istog znaka (NFC). Pogreška je `PARAGRAPH_STYLE_NAME_INVALID`.
- **`align`, `indent` i `layout`** su neobavezni i imaju ista pravila i šifre kao na odlomku (2.1, 2.2 i 2.18).
- **`marks`** je neobavezan neprazan niz oznaka za cijeli odlomak: `bold`, `italic`, `underline`, `smallCaps`, `textColor` i `letterSpacing` (`PARAGRAPH_STYLE_MARKS`), redom i atributima iz odjeljka 3. Druga oznaka daje `PARAGRAPH_STYLE_MARKS_INVALID`.
- Višak ključa u stilu daje `UNKNOWN_FIELD`. Pismo i veličina slova nisu dio stila, nego dolaze iz profila fakulteta. Ni stilovi iz profila se ne upisuju u rad.
- **`style`** na odlomku je `id` stila. Stil kojeg u popisu nema nije pogreška: odlomak se tada prikazuje i izvozi kao da polja nema. Vrijednost koja nije UUID v4 i `style` uz `definition` (2.21) daju `PARAGRAPH_STYLE_INVALID`; na drugom bloku `UNKNOWN_FIELD`.
- **Prednost.** Ključ koji odlomak sam nosi ima prednost pred stilom, a stil pred profilom fakulteta. Zato uz stil `align: "left"`, `indent: 0` i `pageBreakBefore: false` imaju smisla: poništavaju vrijednost stila. `layout` se spaja po ključu, a `border` zamjenjuje cijeli okvir stila. Oznake teksta dodaju se oznakama stila.
- U dokumentu v4 i ranije oba polja daju `UNKNOWN_FIELD`. Granice su izbor ugovora.

### 2.25 Crte tablice (`lineStyle`)

- Neobavezno polje na `table`: `noVertical` (bez okomitih crta), `none` (bez crta), `outer` (samo okvir) ili `three` (crta iznad tablice, ispod zaglavlja i na dnu; ED-POB-90). Odsutno znači pune crte, svi redci i stupci; pune crte se ne zapisuju, pa `"all"`, `null` i sve drugo daje `TABLE_LINE_STYLE_INVALID`.
- Tri vodoravne crte koje traži profil fakulteta (`tableLines: "three"`) imaju prednost: ni one nemaju okomitih crta, a dokument ih ne mijenja.

### 2.26 Bilješka ispod tablice (`note`)

- Neobavezno polje na `table`: običan tekst jednog retka, 1 do 1000 kodnih točaka (`MAX_TABLE_NOTE_CODE_POINTS`), bez razmaka na rubu, po istom pravilu kao `title` i `source`. Sve drugo daje `TABLE_NOTE_INVALID`. Granica je izbor ugovora.
- Ispisuje se kako je zapisana, bez dodane riječi, ispod tablice (i ispod naslova kad je on ispod), a iznad izvora.
- Bilješka i crte nisu podaci tablice: `chartSource.tableSha256` (2.7) ih ne pokriva, pa njihova promjena ne odvaja grafikon od tablice.

### 2.27 Makroi formula (`formulaMacros`)

Kratice za formule cijelog rada, uz `nodes`, `sources` i `cover` na vrhu dokumenta:

```json
"formulaMacros": [
  { "name": "\\R", "args": 0, "body": "\\mathbb{R}" },
  { "name": "\\norm", "args": 1, "body": "\\left\\| #1 \\right\\|" }
]
```

- Neobavezno polje: niz od 1 do 100 članova (`MAX_FORMULA_MACROS`). Rad bez makroa polje nema; prazan niz, `null` i član koji nije objekt daju `FORMULA_MACROS_INVALID`. Član ima točno tri polja, sva obavezna; drugo polje je `UNKNOWN_FIELD`. Redoslijed je dio zapisa i hasha.
- `name`: `\` i 1 do 32 slova engleske abecede, svako ime jednom (veliko i malo slovo se razlikuju), i nijedna naredba s popisa `REFUSED_MACRO_COMMANDS`. Inače `FORMULA_MACRO_NAME_INVALID`.
- `args`: broj argumenata, cijeli broj 0 do 9, uvijek zapisan. Inače `FORMULA_MACRO_ARGS_INVALID`.
- `body`: 1 do 500 kodnih točaka jednog retka. Inače, i za sve dolje navedeno, `FORMULA_MACRO_BODY_INVALID`:
  - `#` stoji samo ispred broja argumenta od 1 do `args`; `##` nije dopušten, a znak `#` piše se `\#`;
  - vitičaste zagrade su uparene (`\{` i `\}` se ne broje), a `\` nije zadnji znak;
  - nema `%` bez `\` (komentar bi sakrio ostatak), `^^` ni `\@`;
  - **ne poziva nijedan makro s popisa rada**, ni sebe ni drugi, ni raniji ni kasniji. Zato se makro razvija u jednom koraku i ne može se vrtjeti u krug;
  - ne sadrži nijednu naredbu iz `REFUSED_MACRO_COMMANDS`: one koje definiraju druge (`\def`, `\let`, `\newcommand`…), mijenjaju čitanje teksta (`\catcode`, `\csname`…) ili dosežu datoteku, adresu ili stranicu oko formule (`\input`, `\href`, `\includegraphics`, `\htmlClass`…).
- **Poslužitelj makroe razvija samo u izvozu u Word, iz kojeg nastaje i PDF.** U dokumentu čuva popis kako je zapisan. `tex` formule ostaje kako ga je student napisao, s pozivom makroa, i provjerava se kao prije; poziv makroa kojeg na popisu nema je valjan dokument.
- Granice i popis odbijenih naredbi su izbor ugovora.

### 2.28 Skupina slika (`group`)

Neobavezno polje na `image`, od ugovora API-ja 1.529.0. Uzastopne slike s istim `id` skupine čine jednu sliku rada, označenu slovima (a), (b), (c) redom kojim stoje u dokumentu; premještanje bloka mijenja i oznaku.

| Polje     | Pravilo                                                     |
| --------- | ----------------------------------------------------------- |
| `id`      | UUID v4 malim slovima; isti na svim slikama skupine         |
| `columns` | `2` ili `3`: broj stupaca mreže                             |
| `title`   | neobavezno; zajednički potpis, pravila kao za `title` slike |

- `columns` i `title` skupine čitaju se s prve slike u nizu; vlastiti `title` i `source` svake slike ostaju njezini.
- Skupina se broji kao jedna slika; unakrsna poveznica na bilo koju njezinu sliku daje broj skupine.
- Neispravna vrijednost daje `IMAGE_GROUP_INVALID` na `group`. `wrap` uz `group` nije dopušten (`IMAGE_WRAP_INVALID`).
- DOCX i ODT slažu skupinu u mrežu bez linija; PDF i tekstualni izvoz ispisuju potpise istim redom.

### 2.29 Prilog (`appendix`)

- Neobavezno polje samo na `heading` **razine 1**, jedina vrijednost `true`. Odsutno znači obično poglavlje; `false`, `null` u dokumentu, druga vrijednost ili druga razina daju `HEADING_APPENDIX_INVALID`. U koraku je `null` odsutno polje, kao za `section`.
- Prilog traje do sljedećeg naslova razine 1. Njegov broj je „Prilog A”, „Prilog B”, …, a naslovi unutar njega „A.1”, „A.1.1”. Prilozi ne ulaze u brojenje ostalih poglavlja, ni uz numeriranje iz profila fakulteta.
- Popis literature koji izvoz dopisuje stoji ispred prvog priloga. Tablice, slike, jednadžbe i ispisi u prilogu broje se po prilogu („Tablica A1”, „Slika B2”, „(A1)”), a poslije priloga rad nastavlja svoj niz. Okviri (teorem i slično) broje se kroz cijeli rad.

### 2.30 Formule u ćelijama tablice (`cellFormulas`)

- Neobavezno polje na `table`: neprazan niz `{ "column": n, "formula": "=SUM(A1:A3)", "row": n }`, poredan po (redak, stupac), svaka ćelija najviše jednom i nikad ćelija prekrivena spajanjem.
- `formula` je jezik formula proračunske tablice (`server/domain/sheet/formula/README.md`); tablica je list u kojem je `A1` prvi stupac prvog retka, i kad je to redak zaglavlja. Formula ne prima znak koji ne prima ni tekst ćelije (NUL, novi redak, znakovi smjera, usamljeni surogat).
- Tekst ćelije je vrijednost koju je klijent izračunao, pa izvoz u Word, ODT i PDF nosi broj. Poslužitelj provjerava sintaksu formule, a vrijednost ne računa ponovno.
- Nevaljan niz ili stavka daje `TABLE_CELL_FORMULAS_INVALID`; `null` i prazan niz odbijaju se.

### 2.31 Blok koda: istaknuti retci, podrijetlo i uloga (`highlightLines`, `origin`, `role`)

Tri izborna polja na `codeBlock`. Bez njih zapis i otisci ostaju isti; u v4 i na drugom bloku daju `UNKNOWN_FIELD`.

| Polje            | Oblik                                                                                                                                                  | Šifra                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ |
| `highlightLines` | 1 do 50 raspona `{ from, to }`; retci od 1, oba kraja uključena, `from` ≤ `to`, uzlazno bez preklapanja, unutar broja redaka bloka                     | `CODE_HIGHLIGHT_INVALID` |
| `origin`         | `{ fileName?, fromLine, toLine }`; 1 ≤ `fromLine` ≤ `toLine` ≤ 1 000 000; `fileName` je uredan tekst do 255 znakova bez `/` i `\` (ime, nikad putanja) | `CODE_ORIGIN_INVALID`    |
| `role`           | `"output"`, `"before"` ili `"after"`; izostavljeno znači običan kod                                                                                    | `CODE_ROLE_INVALID`      |

- Raspon `origin` ne mora odgovarati broju redaka bloka.
- Usporedba su susjedni blokovi `before` pa `after`. Dodani i uklonjeni retci računaju se iz teksta i ne spremaju se.
- U izvozu natpis dobiva npr. „ (Poslije; zbroj.py, redci 10–12)”. Istaknuti redak u DOCX-u i ODT-u ima crtu slijeva i sivu podlogu, a u PDF-u oznaku `> ` na početku, pa se vidi i u crno-bijelom ispisu.
- Isječak koraka nosi samo dio teksta bloka ili ništa od njega, pa gornju granicu `highlightLines` provjerava nastali dokument. Zlatni primjer brisanja bloka s ovim poljima: `server/external/storage/edit-steps-removed-range-code-golden.json`.

### 2.28 Notni zapis (`music`)

Blok s notama zapisanima kao tekst, jedini blok koji v4 nema:

```json
{
  "caption": "Ljestvica",
  "id": "…",
  "notation": "abc",
  "source": "X:1\nK:C\nCDEF|",
  "type": "music"
}
```

- Stoji samo na vrhu dokumenta: ne u okviru ni u ćeliji tablice. Ima točno polja `type`, `id`, `notation`, `source` i neobavezno `caption`; drugo polje je `UNKNOWN_FIELD`.
- `notation` je `abc` ili `musicxml` (`MUSIC_NOTATIONS`). Inače `MUSIC_NOTATION_INVALID`.
- `source` ima 1 do 20 000 kodnih točaka (`MAX_MUSIC_SOURCE_CODE_POINTS`). Smije sadržavati tabulator, LF i CR i ne smije biti samo od praznina; ostali upravljački i zabranjeni znakovi su kao u tekstu. Inače `MUSIC_SOURCE_INVALID`. **Čuva se kako je zapisan**: razmaci na rubu i vrsta novog retka ostaju.
- `caption` je običan tekst jednog retka, 1 do 500 kodnih točaka (`MAX_MUSIC_CAPTION_CODE_POINTS`), bez razmaka na rubu. Sve drugo, i `null`, daje `MUSIC_CAPTION_INVALID`. Blok nema broj u popisima slika, tablica ni ispisa.
- **Poslužitelj zapis ne čita, ne izvršava i ne crta.** Ne provjerava je li valjan ABC ili MusicXML i ne dohvaća ništa na što zapis upućuje.
- U dokumentu v4 i ranije blok je nepoznat (`NODE_TYPE_INVALID`). Granice su izbor ugovora.

### 2.32 Polje (`field`)

`{ "type": "field", "field": "date" | "chapter" | "pageCount" | "wordCount" | "title" | "mentor" }` u `children` mjesto je na kojem gotov rad ispisuje vrijednost koju student ne upisuje.

- Smije stajati u istim blokovima kao prijelom retka (`FIELD_BLOCKS`), pa i u odlomku okvira. Nema drugih ključeva ni oznaka (`UNKNOWN_FIELD`); nepoznata vrijednost daje `FIELD_KIND_INVALID`, u bloku koda `CODE_CONTENT_INVALID`, u `content` fusnote `FOOTNOTE_CONTENT_INVALID`, a u v4 i ranije `INLINE_TYPE_INVALID`.
- U koraku `ductus-edit-steps-v5` zapis je `{ "field": "date", "type": "field" }`, bez `attrs` i `marks`. U hashu uklonjenog raspona (`removedSha256`) polje je, kao i ostali atomi s atributima, onakvo kakvo daje ProseMirror: `{ "attrs": { "field": "date" }, "type": "field" }`; u kodu, fusnoti i formatu v4 `invalid_node`, a nepoznata vrijednost `invalid_value`. Polje se ne uređuje: briše se i umeće.
- `textBlocksOf`, usporedba, broj riječi i naslov poglavlja čitaju ga kao prazno, pa `wordCount` ne broji samog sebe.
- `date` se ispisuje kao „31. 12. 2026.” u vremenskoj zoni Europe/Zagreb, iz vremena spremljene verzije (kod predanog rada iz vremena predaje), pa je ispis predanog rada stalan. Tekstualni izvoz (`rad.txt`) to vrijeme nema i datum ostavlja prazan. Dok su imena skrivena, ni jedan izvoz nastavniku ne ispisuje to vrijeme (ni paket za Merlin), jer vrijeme predaje može otkriti čiji je rad. PDF predanog rada uzima vrijeme samo iz spremljene verzije s istim tekstom; bez nje datum ostaje prazan.
- `chapter` je naslov zadnjeg naslova 1. razine strogo iznad mjesta; prazan kad ga nema.
- `pageCount` i `wordCount` ne čuvaju vrijednost: Word dobiva polja `NUMPAGES` i `NUMWORDS`, ODT `text:page-count` i `text:word-count`, a PDF broj koji izračuna poslužitelj.
- `title` je naslov rada: tema koju je mentor odobrio, inače naslov zadatka. `mentor` je mentor rada, a kad ga rad nema, nositelj kolegija, kao na naslovnoj stranici. Predani rad ispisuje temu, inačicu zadatka i nositelja iz trenutka predaje, a nepredani rad današnje; ime je uvijek današnje. Nepoznata vrijednost i tekstualni izvoz (`rad.txt`) ostavljaju prazno, a tako i svaki izvoz nastavniku dok su imena skrivena, jer odobrena tema može otkriti čiji je rad.

### 2.33 Decimalni stupci tablice (`decimalColumns`)

Neobavezno polje na `table`, od ugovora API-ja 1.528.0: stupci u kojima brojevi stoje poravnati na decimalnom znaku.

- Niz indeksa stupaca od 0, strogo rastući, barem jedan; svaki manji od broja stupaca.
- Neispravna vrijednost daje `TABLE_DECIMAL_COLUMNS_INVALID` na `decimalColumns`.
- Zaglavlje zadržava poravnanje stupca (`columnAligns`). DOCX stavlja decimalni tabulator na ćelije tijela; ODT i PDF poravnavaju te ćelije udesno.

### 2.34 Oblik upućivanja (`form`) i fusnota kao cilj (`id`)

| Polje  | Gdje             | Vrijednost                        | Odsutno                                   |
| ------ | ---------------- | --------------------------------- | ----------------------------------------- |
| `form` | `crossReference` | `"short"`, `"number"`, `"page"`   | puni oblik, kao dosad: „Slika 3”          |
| `id`   | `footnote`       | UUID v4, po pravilu za `id` bloka | na fusnotu nijedno upućivanje ne pokazuje |

- `short` je skraćeni oblik („sl. 3”), `number` samo broj („3”), a `page` broj stranice na kojoj cilj stoji. Zadani oblik nema riječ: `"full"`, `null` i svaka druga vrijednost daju `CROSS_REFERENCE_FORM_INVALID` na `.form`.
- `id` fusnote je jedinstven među ID-jevima svih blokova i fusnota rada, bez obzira na velika i mala slova. `null`, prazan i neispravan daju `NODE_ID_INVALID`, a ponovljen `NODE_ID_DUPLICATE`, na `.id`.
- Upućivanje na fusnotu ima njezin `id` u `targetId`. Postoji li cilj, ni ovdje se ne provjerava.
- Polja su neovisna: svaki oblik smije pokazivati na svaki cilj. U v4 su oba `UNKNOWN_FIELD`.
- Ispis u Wordu, ODT-u i PDF-u:

| Cilj                | Puni oblik         | `short`   | `number` | `page`     |
| ------------------- | ------------------ | --------- | -------- | ---------- |
| poglavlje           | 2.1                | pogl. 2.1 | 2.1      | na str. 12 |
| slika               | Slika 3            | sl. 3     | 3        | na str. 12 |
| tablica             | Tablica 3          | tab. 3    | 3        | na str. 12 |
| ispis koda          | Ispis 3            | isp. 3    | 3        | na str. 12 |
| formula             | (3)                | (3)       | 3        | na str. 12 |
| okvir, prilog       | Teorem 3, Prilog A | kao puni  | 3, A     | na str. 12 |
| fusnota             | bilješka 4         | bilj. 4   | 4        | na str. 12 |
| poglavlje bez broja | naslov             | kao puni  | kao puni | na str. 12 |

Cilj kojeg nema u svakom je obliku „[?]”.

### 2.35 Naslov i brojanje kutije (`title`, `numbering`)

- Oba polja su neobavezna na `box`. Bez njih se dokument, sažetak i ispis ne mijenjaju.
- `title` je ime tvrdnje (npr. „Pitagora”): obrezan tekst bez upravljačkih i zabranjenih znakova, najviše 200 kodnih točaka. Inače `BOX_TITLE_INVALID`.
- `numbering` je `"shared"` (jedan zajednički brojač rada za sve takve kutije) ili `"none"` (bez broja). Bez polja se broji po vrsti, kao dosad. Druga vrijednost, i svaka vrijednost na dokazu (`proof`), daje `BOX_NUMBERING_INVALID`.
- Ispis: „Teorem 2 (Pitagora).”, bez broja „Teorem (Pitagora).”, dokaz „Dokaz (Skica)”. U Wordu zajednički brojač ima polje `SEQ DucturaBox`.
- Upućivanje na kutiju s naslovom ispisuje i naslov („Teorem 2 (Pitagora)”), a oblik `number` samo broj. Kutija bez broja u svakom se obliku zove vrstom i naslovom.

### 2.36 Vodoravna crta (`horizontalRule`)

`{ "type": "horizontalRule", "id": "…" }` je crta od margine do margine između dva bloka.

- Blok nosi samo `id`; svako drugo polje je `UNKNOWN_FIELD`. Debljina i boja nisu dio dokumenta.
- Stoji samo na najvišoj razini dokumenta, ne u okviru, ćeliji ni popisu.
- U v4 i ranije je `NODE_TYPE_INVALID`.

### 2.37 Poglavlje bez broja (`unnumbered`)

- Neobavezno polje samo na `heading` **razine 1**, jedina vrijednost `true`. Odsutno znači poglavlje s brojem; `false`, `null` u dokumentu, druga vrijednost, druga razina ili zajedno s `appendix` daju `HEADING_UNNUMBERED_INVALID`. U koraku je `null` odsutno polje, kao za `section`.
- Vrijedi do sljedećeg naslova razine 1: ni poglavlje ni njegovi podnaslovi nemaju broj, a ostala se poglavlja broje kao da ga nema. U sadržaju (TOC) stoje bez broja, a upućivanje na njih imenuje ih naslovom.
- Klijent polje piše samo ondje gdje ima vrijednost: nijedna starija shema ga nije potpisala.

### 2.38 Skupine popisa literature (`bibliographyGroups`)

- Neobavezno polje na vrhu dokumenta, jedina vrijednost `"sourceType"`. Odsutno znači jedan popis, kao dosad. Svaka druga vrijednost, i `null`, daje `BIBLIOGRAPHY_GROUPS_INVALID` na `$.bibliographyGroups`; u v4 i ranije polje je `UNKNOWN_FIELD`.
- Skupine i naslovi idu ovim redom: „Knjige” (`book`, `chapter`), „Članci” (`article`), „Mrežni izvori” (`web`), „Ostalo” (sve druge vrste). Prazna skupina se ne ispisuje, a unutar skupine redoslijed je isti kao bez polja.
- Navodi u tekstu i zapisi izvora se ne mijenjaju: slovo uz godinu (2020a, 2020b) dodjeljuje se po cijelom popisu, prije podjele.
- Brojčani stilovi (`ieee`, `vancouver`) popis slažu po redu navođenja, pa polje zanemaruju.

## 3. Oznake teksta koje dodaje v5

| Oznaka                 | Zapis                                                         | Pravilo atributa                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| precrtano              | `"strike"`                                                    | nema                                                                                                                                                           |
| podcrtano drugom crtom | `{"type": "underlineStyle", "style": "wavy", "color": "red"}` | `style`: `single`, `double`, `dotted`, `dashed`, `wavy`; `color`: ime boje, neobavezno                                                                         |
| mala velika slova      | `"smallCaps"`                                                 | nema                                                                                                                                                           |
| boja teksta            | `{"type": "textColor", "color": "blue"}`                      | `color`: ime boje (2.18)                                                                                                                                       |
| razmak znakova         | `{"type": "letterSpacing", "twips": 20}`                      | `twips`: cijeli broj -40 do 200, osim 0, u dvadesetinama točke                                                                                                 |
| pojam kazala           | `{"type": "indexTerm", "term": "Pojam", "sub": "uži pojam"}`  | `term`, `sub`, `see`, `seeAlso`: svi neobavezni, neprazan tekst do 200 kodnih točaka bez upravljačkih i zabranjenih znakova, prijeloma retka i U+FFFE i U+FFFF |

- Kanonski redoslijed v5 (`MARK_V5_ORDER`): `bold`, `italic`, `underline`, `underlineStyle`, `strike`, `smallCaps`, `sup`, `sub`, `textColor`, `letterSpacing`, `highlight`, `lang`, `link`, `indexTerm`, `paste`, `imported`. Međusobni redoslijed ranijih oznaka nije se promijenio. Krivi redoslijed daje `MARKS_UNSORTED`, dvaput `MARKS_DUPLICATE`, a `{"type": "strike"}` i `{"type": "smallCaps"}` `MARK_INVALID`, kao svaka oznaka bez atributa u v4.
- **Jedan zapis podcrtanog.** Obična crta ostaje `"underline"`. `underlineStyle` nikad ne stoji uz `underline` (`MARKS_EXCLUSIVE`), a `style: "single"` je valjan samo uz `color`; bez nje daje `MARK_ATTRIBUTE_INVALID` na `style`.
- Nevaljana vrijednost atributa daje `MARK_ATTRIBUTE_INVALID`, a višak atributa `UNKNOWN_FIELD`, kao u v4. `highlight` ostaje heksadecimalna boja iz v4.
- `strike` i ostale oznake iz tablice smiju stajati gdje i oznake oblikovanja v4: na tekstu u `paragraph`, `heading`, `bulletItem`, `orderedItem` i `quote`. U `codeBlock` ne (`CODE_CONTENT_INVALID`), a ni u `content` fusnote (`FOOTNOTE_CONTENT_INVALID`): skup oznaka fusnote ostaje onaj iz ugovora v4, odjeljak 3.3.
- `ADJACENT_TEXT_SAME_MARKS` razlikuje tekst s oznakom i bez nje, a i istu oznaku s drugim atributom.
- U dokumentu v4 i ranije svaka oznaka iz tablice daje `MARK_INVALID`.

- **Pojam kazala** (ED-POB-131). Bez `term` pojam je sam označeni tekst. `sub` je niža razina, `see` i `seeAlso` upućuju na drugi pojam. Izvoz u Word piše polje `XE` uz svako mjesto i polje `INDEX` na kraju rada, a ODT `text:alphabetical-index-mark` i `text:alphabetical-index`; rad bez oznake nema kazalo. Ispisano kazalo nema brojeve stranica dok ga program za obradu teksta ne osvježi. Ostali izvozi oznaku ne ispisuju.

## 4. do 7. Nepromijenjeno

Blokovi koda, okviri, formule, unakrsne poveznice i naslovnica pišu se kao u ugovoru v4, a tako i tablice i slike osim neobaveznih polja iz odjeljaka 2.4 do 2.7.

## 8. Potrošači

Čisti potrošači domene čitaju v5 kao v4:

| Potrošač                         | Ishod u v5                                                                                                                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `normalizeDocument`              | kao v4; `align`, `indent`, `level` i polja iz odjeljaka 2.4 do 2.7 ostaju bajt-jednaki; spajanje susjednog teksta uspoređuje i `strike`                                                 |
| `documentsEqual`, `contentEqual` | kao v4; obje strane moraju biti iste verzije, pa v4 i v5 nikad nisu jednaki; odsutno nije jednako zadanom (odjeljak 2.2)                                                                |
| `textBlocksOf`                   | kao v4; poravnanje, uvlaka i razina ne mijenjaju tekst; navod nepotpunog izvora čita se kao u ispisu (2.12), npr. `(Naslov, [nepotpuno]: 7)`, pa takav rad ne ruši brzi pregled zadatka |
| `documentWordCount`              | kao v4                                                                                                                                                                                  |
| `consumers-v4.ts`                | kao v4; kanonske oznake po `MARK_V5_ORDER`, pa se `strike` ne gubi                                                                                                                      |
| prijedlozi suradnje (`apply.ts`) | čista funkcija: izmjenu primjenjuje na dokument iste verzije i ponovno ga provjerava po toj verziji; od PR-a 2 i ruta prima živi dokument v5                                            |

Od PR-a 2 (odjeljak 11) rad v5 čitaju kao rad v4: replay (`ductus-edit-steps-v5`, revizija nula v5) i rekonstrukcija, provjera lanca i noćna provjera, usporedba verzija, komentari, zapis predaje, riječi po sesiji, otvaranje evidencije (`workSchemaVersion: 5`; rad koji se smije uređivati nosi isto zaglavlje `ductura-underline: v4` kao rad v4), prihvat uživo, prijedlog i prihvaćanje prijedloga nad živim dokumentom v5, brzi put nastavnika i dodavanje uvezenog dokumenta v4 na kraj rada v5 (rad ostaje v5). Verzija se i dalje uzima iz rada.

Izvoz u Word, ODT i PDF i datoteke za Merlin pišu v5 (V5-IZVOZ). I dalje odbija, kao prije, dijeljenje podrijetla (`unsupported_format`, kao v4); v5 ne skraćuje tiho na v4.

**Uvoz u rad v5** radi kao u rad v4. Datoteka se čita u blokove v2 (`work.imports.post`) ili v4 (`work.imports.preview.post`), neovisno o verziji rada; blokove v5 daju samo `work.imports.preview-lists.post` i `work.imports.review.post`, s oblikom, početnim brojem i razinama popisa. Ti su blokovi bez promjene valjani i u v5, pa ih uređivač dodaje u rad kao običnu izmjenu, a rad ostaje svoje verzije. ODT se ni u jednoj verziji ne uvozi u tekst rada (`422 invalid_document`), nego samo kao verzija uz kontrolnu točku, spremljena kao v2. Provjerava `tests/db/student-work-versions-e2e.integration.test.ts` za v4 i v5.

**Polja iz odjeljaka 2.4 do 2.7.** Tekst, broj riječi i podjela na blokove ih ne čitaju. Replay v5 zna sva četiri polja (odjeljak 11.1). Izvoz u Word i ODT piše širine stupaca i opis slike; ostalo u izvozu (`wrap`, `chartSource`) ide zasebnim zadacima (ED-POB-65-SRV, ED-POB-66-SRV). Usporedba verzija (`server/evidence/compare/blocks.ts`) tablicu prenosi sa svim poljima, pa je tablica kojoj su se promijenile samo širine promijenjena tablica (stara uklonjena, nova dodana, `changed` u `moves`). Odgovor rute `work.changes-since-review-structured.get` nosi neobavezno `columnWidths` tablice (cijeli brojevi od `10`, barem jedan; ugovor API-ja 1.431.0); odsutno znači jednake širine.

**Izgled tablice (2.8 do 2.11, 2.14 i 2.15).** Tekst, broj riječi, podjela na blokove i hash tablice iza grafikona (2.7) ga ne čitaju. Replay v5 zna svih šest polja. Usporedba verzija ih prenosi, a odgovor rute `work.changes-since-review-structured.get` nosi ih kao neobavezna polja (ugovor API-ja 1.460.0, a `verticalAlign` i `cellAligns` 1.500.0). Izvoz u Word, ODT i PDF i datoteke za Merlin pišu svih šest polja; u PDF-u za Merlin najmanja visina retka zaokružuje se naviše na cijeli broj redaka teksta. Spojena ćelija uzima poravnanje svoje gornje lijeve ćelije. Kad se redak u PDF-u za Merlin nastavlja na idućoj stranici, okomiti položaj vrijedi unutar dijela ćelije na pojedinoj stranici.

**Oblik i početak popisa (2.16 i 2.17).** `normalizeDocument`, `documentsEqual` i hash sadržaja obuhvaćaju oba polja; tekst, broj riječi i podjela na blokove ih ne čitaju. U zapisu nastanka njihova je promjena korak nad stavkom i nema napisanog ni obrisanog teksta. Usporedba verzija stavku ostavlja `unchanged`, a u `moves` je daje kao `changed` s `formatting: true` (neobavezno polje, ugovor API-ja 1.507.0) kad su se promijenili samo oblik ili početni broj. Izvoz u Word (pravo numeriranje), ODT i PDF, datoteke za Merlin i tekstni izvoz pišu oblik i broj. Uvoz iz Worda čita ih samo kroz preglede `work.imports.preview-lists.post` (ugovor API-ja 1.508.0) i `work.imports.review.post` (1.510.0; [izvadak](import-preview-v4.md)).

**Oblikovanje odlomka i teksta (2.18 i 3).** `normalizeDocument`, `documentsEqual` i hash sadržaja obuhvaćaju `layout` i nove oznake; tekst, broj riječi i podjela na blokove ih ne čitaju. Replay v5 ih zna. Usporedba verzija promjenu samo `layout` ili nove oznake još ne javlja kao promjenu oblikovanja (kao ni poravnanje). Izvoz u Word, ODT i PDF piše svaki ključ i svaku oznaku; polje kojeg nema ne mijenja nijedan bajt izvoza. U paketu za Merlin DOCX ih nosi jednako, a PDF ih ne nosi: ispisuje tekst bez `layout` i bez novih oznaka. Uvoz iz Worda kroz `imports/review-full` i `imports/preview-full` čita `smallCaps`, `textColor`, `letterSpacing` i `highlight` ([izvadak](import-preview-v4.md)); ostalo još ne (odjeljak 11.4).

**Crte i bilješka tablice (2.25 i 2.26).** Izvoz u Word, ODT i PDF i datoteke za Merlin pišu oboje, tekst rada nosi bilješku prije izvora, a replay v5 zna oba polja. Usporedba verzija čita bilješku kao redak teksta tablice, a odgovor rute `work.changes-since-review-structured.get` nosi oba polja kao neobavezna (ugovor API-ja 1.525.0). U tom odgovoru `lineStyle` ostaje samo `noVertical`; `none`, `outer` i `three` idu u neobavezno polje `tableBorder`, da objavljeni popis vrijednosti ostane isti starim klijentima. Tablica bez ovih polja izvozi se s istim bajtovima kao prije. Uvoz ih ne čita.

**Popisi i odjeljci (2.19 do 2.22).** Isto kao u prethodnom odlomku: polja su u hashu, ne mijenjaju tekst ni broj riječi, replay ih zna, a usporedba i uvoz još ne. Izvoz piše `marker`, `checked` (☒ i ☐) i `definition`, a Word i PDF iz njega i `section`; ODT i PDF u paketu za Merlin `section` još ne. U izvozu `checked` ima prednost pred `marker`, a `marker` pred `listStyle`. U paketu za Merlin DOCX nosi sve isto, a PDF nosi znak stavke bez `definition`: obavljenu stavku piše kao ☑, jer njegovo pismo nema ☒, a `marker` kojeg to pismo nema ispisuje kao „?”.

**Prijelom retka (2.23).** `textBlocksOf` i usporedba verzija čitaju ga kao znak novog retka, broj riječi kao granicu riječi, a naslov poglavlja (`deriveChapters`), sadržaj i naslov izvezene datoteke kao razmak. Izvoz piše `<w:br/>` u Word, `<text:line-break/>` u ODT i novi redak u PDF; obostrano poravnat redak ispred prijeloma u PDF-u se ne razvlači. Snimka izvoza navodi `hardBreak: "exported"` samo za rad koji ga ima, pa ranije snimke imaju iste bajtove i hash.

**Stilovi odlomka (2.24).** Popis stilova i `style` su u hashu, `normalizeDocument` i `documentsEqual`, a tekst, broj riječi i podjela na blokove ih ne čitaju. Replay v5 ih zna; usporedba verzija promjenu stila još ne prikazuje. Izvoz u Word i ODT svaki stil iz popisa, i neupotrijebljen, piše kao pravi imenovani stil, a odlomak na njega upućuje i sam nosi samo svoje ključeve. Ako datoteka već ima stil tog imena (npr. „Title”), vlastiti dobiva prvi slobodan broj („Title 2”). U paketu za Merlin DOCX ih nosi jednako, a PDF iz stila uzima samo poravnanje i uvlaku. Snimka izvoza navodi `paragraphStyles: "exported"` samo za rad koji ih ima. Uvoz iz Worda s popisima (cijeli odgovor) vraća ih natrag: vlastiti (`customStyle`) stil koji neki odlomak tijela koristi, i svaki koji je izvoz zapisao za rad (`OwnStyle1` …), s onim što odlomak sam postavlja preko stila. Podebljanje, kurziv, mala velika slova, boja, razmak slova i obična crta stila ostaju, druga vrsta crte postaje obična, a pismo i veličina slova ne uzimaju se. Stil čije ime dokument ne prima izostavlja se.

**Makroi formula (2.27).** `normalizeDocument`, `documentsEqual` i hash sadržaja obuhvaćaju polje; tekst, broj riječi i podjela na blokove ga ne čitaju. Replay v5 ga zna (odjeljak 9, točka 11). `rad.json` ga nosi jer je bajt po bajt spremljeni tekst. Izvoz u Word, a time i PDF koji iz njega nastaje, njime razvija formule u jednadžbe; ODT i `rad.txt` formulu ispisuju kao LaTeX kako je napisana. Usporedba verzija promjenu popisa ne javlja, a uvoz ga ne čita.

**Skupine literature (2.38).** `normalizeDocument`, `documentsEqual` i hash sadržaja obuhvaćaju polje; tekst, broj riječi i podjela na blokove ga ne čitaju. Replay v5 ga zna (odjeljak 9, točka 15). Izvoz u Word i ODT, a time i PDF, piše naslov svake skupine kao naslov bez broja, jednu razinu ispod naslova popisa (najdublje razina 3). Izvoz bez odabranog stila i `rad.txt` ostaju jedan popis. Usporedba verzija promjenu polja ne prikazuje.

**Notni zapis (2.28).** `normalizeDocument`, `documentsEqual` i hash sadržaja obuhvaćaju blok; broj riječi i podjela na tekstne blokove ga ne čitaju. Replay v5 ga zna (odjeljak 9, točka 12). Usporedba verzija uspoređuje opis, vrstu i zapis po redcima, kao tekst. Izvoz u Word, ODT i PDF, datoteke za Merlin i `rad.txt` pišu redak „Notni zapis (ABC)” ili „Notni zapis (MusicXML)” s opisom iza dvotočke, a ispod njega zapis redak po redak; snimka izvoza zato navodi `music: "degraded"`, samo za rad koji ga ima. Komentar na bloku u popisu navodi opis, a bez njega zapis. Uvoz ga ne stvara.

**Izvori (2.12).** Ispis svih šest stilova, izvoz u Word, ODT i PDF, datoteke za Merlin i tekstni izvoz pišu nepotpun izvor s oznakom. Replay v5 čita i piše zapis izvora doslovno. Biblioteka izvora nije dio dokumenta. Zapis iz ovog odjeljka prima i vraća kroz `student.work-source-records.get` i `.put` (ugovor API-ja 1.486.0), a stare rute popisa i nastavnikova pregleda (`teacher.source-guidance.get`) vraćaju samo zapise koje i v2 može držati. Od ugovora 1.490.0 nastavnik sve izvore rada, s popisom polja koja nedostaju, čita kroz `teacher.source-guidance-records.get`. Uvoz datoteke kroz `student.work-source-records.import.post` prima i nepotpun unos i nova polja, a dovoljni su naslov i poznata vrsta: ništa se ne dopunjuje, pa web izvor bez datuma pristupa ostaje bez njega. Vrste iz odjeljka 2.12.1 prima `student.work-source-entries.import.post`, svaku tek kad više nije u `sourceTypesNotWritten`. Stari uvoz (`student.work-sources.import.post`) i dalje odbija nepotpun unos. Izvoz literature sadrži sve izvore, a polje kojeg nema izostavlja.

**Navod više izvora (2.13).** Popis literature, ispis svih šest stilova, izvoz u Word, ODT i PDF, datoteke za Merlin, tekstni izvoz i brzi put nastavnika čitaju sve izvore navoda. Stari brojčani izvoz bez odabranog stila piše ih u jednoj uglatoj zagradi. `normalizeDocument` i usporedba verzija prenose polja kako su zapisana, a broj riječi ih ne čita, kao ni `locator`. Uvoz ih ne stvara.

**Nenavedeni izvori u popisu literature (ED-POB-106).** Dokument se ne mijenja: izvor ostaje u `sources` i kad ga nijedan navod ne imenuje. Popis literature i dalje ima samo navedene izvore, osim kad student za Word ili PDF izrijekom odabere i nenavedene (`work.export-with-uncited.get`, `work.export-pdf-with-uncited.get`). Vrijedi za v2 do v5; izbor se ne sprema u rad.

**Boje markera u izvozu (ED-POB-115).** Student za Word i PDF bira „s bojama” ili „bez boja”: `work.export-choice.get` i `work.export-pdf-choice.get` s `highlights=keep|none` (zadano `keep`) i neobaveznim `uncited`. `none` izostavlja samo oznaku `highlight`; tekst i ostalo oblikovanje ostaju, a izbor se ne sprema u rad.

**PDF za ispis (ED-POB-161).** `work.export-pdf-print.get` daje PDF istim čitateljima kao `work.export-pdf.get`, uvijek običan (`format: "pdf"`, `reportHash: null`), nikad PDF/A. Ruta je zasad samo ugovor (`CONTRACT_ONLY`). Upit je neobavezan i ne sprema se u rad:

- `highlights` i `uncited` kao u `work.export-pdf-choice.get`;
- `mark=draft` stavlja oznaku nacrta na svaku stranicu, a njezin tekst daje poslužitelj. Predana verzija oznaku nikad ne dobiva, pa je `mark` u odgovoru tada `null`;
- `pages`, npr. `2-5,8`, bira fizičke stranice od 1. Svaka se ispisuje jednom, redom kojim stoji u radu. Stranica iza kraja rada i raspon koji završava prije početka su 422;
- `pagesPerSheet=1|2` (zadano `1`) slaže već odabrane stranice na list;
- `comments=true|false` (zadano `false`) dodaje komentare koje čitatelj u radu ionako smije čitati, nikad tuđe privatne bilješke.

`documentPages` je broj svih stranica rada, prije `pages` i `pagesPerSheet`, a `pageCount` broj stranica (ili listova) u dobivenoj datoteci. Upit čita `printOptionsOf` (`server/downloads/export/print.ts`).

**Komentari u Wordu (ED-POB-58).** Samo na zahtjev, kroz `work.export-comments.get` (upit kao `work.export-choice.get`), Word nosi komentare rada kao prave Wordove komentare na mjestu. Čita ih isti popis kao uređivač (`collaboration.list_comments_v3`), pa u datoteku ulaze samo objavljeni komentari koje ta osoba ionako vidi; nacrti i privatne bilješke nikad. Komentar stoji točno na označenom tekstu. Ako tog teksta više nema, stoji na odlomku i navodi ga, a opći komentar i komentar na nestali odlomak stoje na naslovu rada. Autor je uloga („Student”, „Nastavnik”), bez imena. Dokument i snimka se ne mijenjaju: otisak imenuje samo tekst.

**Tabulatori i vodoravna crta (2.18, 2.36).** Broj riječi i podjela na tekstne blokove crtu ne čitaju. Word i ODT pišu mjesta tabulatora kao svoja, a mjesto iz stila kojeg odlomak nema u Wordu poništavaju (`clear`); ODT ih mjeri od uvlake odlomka. Crta je u oba prazan odlomak sa stilom „Horizontal Line” i donjim okvirom, a u PDF-u paketa za Merlin nacrtana crta. Snimka izvoza navodi `horizontalRule: "exported"` samo za rad koji ju ima.

## 9. Format koraka `ductus-edit-steps-v5`

Format v5 je format v4 (ugovor v4, odjeljak 9) uz ova pravila:

1. **Atributi odlomka.** ProseMirror čvor `paragraph` ima atribute `align`, `indent` i `variantGroup`, svaki zadano `null`. `null` u koraku znači odsutno polje, pa ga projekcija u dokument izostavlja. Nevaljana vrijednost daje `invalid_value` s putem atributa; `align` ili `indent` na drugom čvoru `unknown_field`. Isto vrijedi za `layout` na pet čvorova iz odjeljka 2.18; put pogreške vodi do ključa u njemu. Tako i `definition` na `paragraph` i `section` na `heading`.
2. **Razina.** `level` na `bulletItem` i `orderedItem` prima `0` do `8` (ili `null`); izvan raspona `invalid_value`. Tako i `listStyle` na obje stavke, `start` na `orderedItem` te `marker` i `checked` na `bulletItem`: `null` znači odsutno polje, nevaljana vrijednost daje `invalid_value`, a polje na drugom čvoru `unknown_field`.
3. **Promjena poravnanja, uvlake, razine, oblika, početnog broja, `layout` i polja iz 2.19 do 2.22** je `setNodeMarkup`, dakle `replaceAround`, kao promjena `variantGroup` u v4.
4. **Precrtano.** `addMark` i `removeMark` rade i sa `strike`. Oznaka `strike` u sliceu bloka koda ili u `content` fusnote daje `invalid_node`. Tako i ostale oznake iz odjeljka 3; `twips` je u koraku broj, a svaki drugi atribut oznake tekst. U shemi replaya `underline` i `underlineStyle` isključuju jedna drugu, pa dodavanje jedne skida drugu.
5. **Neobavezna polja atoma.** `alt`, `wrap` i `chartSource` na `image` te `columnWidths`, `widthPercent`, `align`, `rowHeights`, `columnAligns`, `verticalAlign`, `cellAligns`, `lineStyle` i `note` na `table` su atributi istog imena. Kao svako neobavezno polje atoma u v4, odsutno polje se u koraku izostavlja, a `null` daje `invalid_value`. Nevaljana vrijednost daje `invalid_value` s putem atributa, polje na drugom čvoru i višak ključa u `chartSource` `unknown_field`. Promjena polja je zamjena cijelog atoma s istim `nodeId` (ugovor v4, odjeljak 9, točka 3).
6. **Izvor.** `sourceSet` prima izvor po odjeljku 2.12; `removedSha256` je hash bajtova zapisa koji se zamjenjuje, pa i nepotpunog. Pogreška je `invalid_value` s putem polja. U formatu v4 takav je izvor `invalid_value`.
7. **Navod.** Šest polja iz odjeljka 2.13 su atributi čvora `citation` istog imena. Odsutno polje se u koraku izostavlja, a `null` i nevaljana vrijednost daju `invalid_value` s putem polja (npr. `….also[0].suffix`); višak ključa je `unknown_field`. Promjena navoda je zamjena cijelog atoma. U shemu klijenta pet polja bez `purpose` ulazi odjednom, a `purpose` poslije njih: replay prima uklonjeni raspon potpisan bez njih, ili samo bez `purpose`, jedino ako ih na svim navodima raspona nema.
8. **Izbor formata.** `parseEditSteps` prima pet formata (`ductus-edit-steps-v1` do `-v5`) i za nepoznat vraća `unsupported_format`. Format v4 i dalje odbija `align` i `indent` odlomka, `listStyle` i `start` stavke, `layout`, polja iz 2.19 do 2.22 te polja iz točaka 5 i 7 (`unknown_field`), oznake iz odjeljka 3 (`invalid_mark`) i razinu iznad 2 (`invalid_value`). Replay nad radom v5 prima samo `ductus-edit-steps-v5`, a nad radom v4 samo `-v4` (PR 2); shema replaya v5 je zasebna, pa stanje jedne verzije ne prolazi replayer druge (`invalid_document`).
9. **Prijelom retka.** `hardBreak` je u sliceu `{ "type": "hardBreak" }`, bez `attrs` i `marks` (`unknown_field`). U bloku koda i u fusnoti daje `invalid_node`, a tako i u formatu v4. `addMark` preko njega na njemu ne ostavlja oznaku. Brisanje prijeloma je uklonjeni raspon i traži `removedSha256`; raspon s prijelomom ima u hashu isti zapis `{ "type": "hardBreak" }`.
10. **Stilovi odlomka.** Korak `{ "stepType": "paragraphStylesSet", "paragraphStyles": […], "removedSha256": "…" }` postavlja cijeli popis. Bez `paragraphStyles` ga uklanja. `removedSha256` je hash kanonskog zapisa popisa koji se zamjenjuje i mora postojati točno kad rad već ima popis. Korak koji ništa ne mijenja je `not_canonical`, nevaljan popis `invalid_value` s putem polja, a u formatu v4 korak je `unknown_step_type`. `style` je atribut čvora `paragraph`, zadano `null`, i mijenja se kao `align`; u formatu v4 je `unknown_field`.
11. **Makroi formula.** `{"stepType": "formulaMacrosSet", "formulaMacros": [...], "removedSha256": "..."}` postavlja cijeli popis, a bez `formulaMacros` ga uklanja, kao `coverSet` naslovnicu. `removedSha256` je SHA-256 bajtova JCS zapisa prijašnjeg popisa: obavezan kad ga rad ima, a zabranjen kad ga nema (`removed_range_record`). Korak koji ništa ne mijenja daje `not_canonical`, nevaljan popis `invalid_value` s putem polja (npr. `$[0].formulaMacros[1].body`). U formatu v4 takav korak je `unknown_step_type`.
12. **Notni zapis.** `music` je atom bloka s atributima `notation`, `source` i `caption`, kao ostali atomi bloka. Odsutan `caption` se u koraku izostavlja, a `null` i nevaljana vrijednost daju `invalid_value`; drugo polje je `unknown_field`. Promjena zapisa je zamjena cijelog atoma. U hashu uklonjenog raspona odsutan `caption` je `null`. U formatu v4 blok je `invalid_node`.
13. **Oblik upućivanja i `id` fusnote.** Polja iz 2.34 su u koraku polja atoma `crossReference` i `footnote`. Odsutno se izostavlja; `null` i nevaljan `form` daju `invalid_value` na `.form`, a nevaljan `id` `invalid_node_id` na `.id`. U koraku je `id` pisan malim slovima. Promjena polja je zamjena cijelog atoma; u formatu v4 oba su `unknown_field`.
14. **Vodoravna crta.** `horizontalRule` je atom bloka bez atributa osim `nodeId`; svako drugo polje je `unknown_field`, a u formatu v4 blok je `invalid_node`. Tabulatori idu s cijelim `layout` (točka 1).
15. **Skupine literature.** `{"stepType": "bibliographyGroupsSet", "bibliographyGroups": "sourceType"}` postavlja polje iz 2.38, a bez `bibliographyGroups` ga uklanja. Hash prijašnje vrijednosti se ne šalje jer je vrijednost samo jedna (`removedSha256` je `unknown_field`). Druga vrijednost je `invalid_value` na `.bibliographyGroups`, korak koji ništa ne mijenja `not_canonical`, a u formatu v4 korak je `unknown_step_type`.

## 10. v5 revizija nula i otvaranje rada kao v5

Struktura kao u v4, uz `schemaVersion: 5`:

```
{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":5,"sources":[]}
```

- SHA-256 tih 121 UTF-8 bajta je `f13ed1c53be800bd11a7d111e386241e95aa31220a9b62d9a5d967899d360cba` (izračunato izvan koda, `sha256sum`; istim postupkom dobiva se i zapisani hash v4). Test ga uspoređuje sa zapisanim heksom. Dodaju se `REVISION_ZERO_V5_JCS` i `REVISION_ZERO_V5_SHA256`; konstante v1 do v4 se ne mijenjaju.
- **PR 1 ne mijenja bazu, rute ni ugovore ruta.** PR 2 dodaje funkciju `evidence.revision_zero_document_v5()` (migracija `20261225440000`), tip baze (`server/database/evidence-work-version.ts`) zna verzije 1 do 5, a ruta otvaranja evidencije može vratiti `workSchemaVersion: 5`. Rad v5 stvara samo klijent koji to zatraži (sljedeća točka), a okidač iste verzije odbija svaku snimku čija se verzija razlikuje od verzije revizije nula.
- **Početak rada (ED-POB-63-SRV, migracija `20261228210000`).** `POST /api/v1/evidence/open` prima neobavezno `maxWorkSchemaVersion` (4 ili 5): najnoviju verziju koju klijent zna pisati. Čita se samo kad zahtjev započinje tekstni rad: 5 ili izostavljeno polje započinje ga kao v5, a 4 kao v4. I `POST /api/v1/assignments/{id}/start` uvijek započinje v5. Postojeći rad, i zajednički rad tima, zadržava svoju verziju. Druga vrijednost je `422 invalid`.
- **Preglednik koji ne zna v5.** Verziju dobiva u odgovoru otvaranja (`workSchemaVersion: 5`, bez `schemaVersion`) prije prvog upisa. Njegov upis v4 poslužitelj odbija i ništa ne sprema: predaja segmenta je `422 {"status":"invalid"}`, a stanje uživo `422 invalid_document`. Isto vrijedi za svakog člana tima. Klijent zadržava lokalni tekst i traži osvježavanje stranice po verziji iz odgovora otvaranja, ne po šifri odbijanja.
- Prihvat evidencije (`server/evidence/service.ts`) odbija snimku čija verzija nije verzija rada iz konteksta, a prihvat uživo (`server/database/live-state.ts`, `versionAllowed`) prima samo verziju rada (ili v1 ako je ne može pročitati). Izričito odbijanje v5 na ruti uživo (PR 1) uklonio je PR 2. Verzija se uvijek uzima iz rada, nikad od klijenta.
- Izvoz u Word, ODT i PDF i datoteke za Merlin pišu v5. Brzi put nastavnika od PR-a 2 čita v5 kao v4.
- Nema pretvorbe rada v4 u v5.

## 11. Redoslijed PR-ova

1. **Domena** (ovaj PR): shema, validator, oznaka, potrošači iz odjeljka 8, revizija nula, format koraka, datoteka konstanti za klijenta, ovaj ugovor.
2. **Evidencija, replay i ruta:** replay v5, rekonstrukcija, otvaranje i prihvat; `Literal(5)` u ugovoru rute je glavna promjena (6.0.0, odobreno); migracija s funkcijom v5 revizije nula, pgTAP i test koji veže migraciju za konstante iz odjeljka 10.
3. **Izvoz i otvaranje:** DOCX (`strike`, `w:ind` i `w:jc`, numeriranje), ODT; migracija kojom `app.open_student_work` novi rad otvara kao v5 na zahtjev klijenta (odjeljak 10). WEB šalje 5 tek kad su editor v5 i zaštita starog preglednika spojeni.

### 11.1 Neobavezna polja tablice i slike

1. **ED-POB-64-SRV** (ovaj dodatak): validator, čitač koraka, konstante za klijenta, zlatni vektori i ovaj tekst.
2. **ED-POB-64-SRV-2:** replay v5 zna četiri polja. Dodavanje atributa u njegovu shemu mijenja kanonski oblik uklonjenog raspona (`removedSha256`), pa mora prihvatiti i ranije potpisane zapise bez tih atributa.
3. **ED-POB-64-USPOREDBA-SRV:** odgovor usporedbe verzija poznaje `columnWidths` (odjeljak 8).
4. **ED-POB-64 (WEB)** i slanje opisa slike kreću tek kad su koraci 2 i 3 spojeni. Klijent prije toga ne šalje nijedno od četiri polja.
5. **TABLICA-POLJA-V5:** izgled tablice (2.8 do 2.11): validator, čitač koraka, replay, usporedba verzija, konstante, zlatni vektori i ovaj tekst. U shemu klijenta sva četiri polja ulaze odjednom: replay prima uklonjeni raspon potpisan bez njih samo ako nedostaju sva četiri.
6. **Fusnota.** Shema klijenta nema `content` fusnote, pa replay prima i raspon potpisan bez njega, po pravilu iz ugovora v4, odjeljak 9, točka 4. `level` stavke popisa klijent v5 zna, pa raspon bez njega u v5 nije valjan.
7. **TABLICA-PORAVNANJE-V5:** poravnanje ćelija (2.14 i 2.15), isti dijelovi. U shemu klijenta oba polja ulaze odjednom. Prvo ih mora primati poslužitelj, zatim ih klijent smije slati. Klijent koji u dokumentu v5 naiđe na polje koje ne poznaje ne otvara rad za uređivanje i ne ispušta to polje; isto vrijedi za svako buduće polje v5. Radnje nad tablicom (retci, stupci, spajanje, zalijepljeno) ulaze u klijenta zajedno s poljima, ne poslije.
8. **Raspon starijeg klijenta.** Replay prima uklonjeni raspon samo u oblicima koje je neka shema klijenta v5 stvarno pisala, a ne u svakoj kombinaciji polja. Polja su u klijenta ulazila ovim redom: `alt`; `wrap`, `chartSource` i `columnWidths`; izgled tablice (2.8 do 2.11). Polja navoda (2.13) i poravnanje ćelija (2.14 i 2.15) smiju ući bilo kojim redom. Oblik i početak popisa (2.16 i 2.17) ulaze zajedno, prije, između ili poslije tih dviju skupina. Uz svaku shemu `content` fusnote smije nedostajati. Raspon koji nosi vrijednost polja prima se samo od sheme koja to polje ima. `layout` (2.18) ulazi poslije svih njih: shema koja ga zna ima i sva ranija polja, a smiju joj nedostajati samo `content` fusnote i polja iz 2.19 do 2.22. Ta polja (`definition`, `section`, `checked`, `marker`) ulaze sva odjednom, zajedno s `layout` ili poslije njega. `purpose` navoda ulazi poslije ostalih polja navoda, poravnanja ćelija i polja 2.16 i 2.17, a prije, između ili poslije `layout` i polja iz 2.19 do 2.22. `style` odlomka (2.24) ulazi poslije svih njih: raspon bez njega prima se od svake ranije sheme, a shema koja ga zna ima i sva ranija polja, a smije joj nedostajati samo `purpose` navoda i `content` fusnote. `lineStyle` i `note` (2.25 i 2.26) ulaze zajedno, poslije polja 2.4 do 2.17 osim `purpose`; `layout`, polja iz 2.19 do 2.22, `style` i `purpose` smiju ući prije ili poslije njih. `group` slike (2.28) ušlo je neovisno o `style` i o poljima tablice, pa svaka shema s popisa vrijedi s njim i bez njega. `appendix` naslova (2.29) ulazi poslije svih njih, pa svaka shema s popisa vrijedi s njim i bez njega. `unnumbered` naslova (2.37) nema nijedna starija shema, a današnji ga uređivač piše samo s vrijednošću. `usageRight` (2.7.1) smije ući bilo kojim redom s ostalim poljima, pa svaka shema s popisa postoji s njim i bez njega. `license` (2.7.2) također smije ući bilo kojim redom. Buduće polje dobiva vlastite sheme na tom popisu.
9. **ED-POB-120-SRV:** oblik i početak popisa (2.16 i 2.17). Redoslijed: web koji prima `formatting` u odgovoru usporedbe, poslužitelj, zatim web koji polja čita i čuva, pa tek onda web koji ih piše i koji zove novu rutu uvoza. Točka 7 (nepoznato polje) vrijedi i ovdje.

10. **Polja iz 2.34.** U hashu uklonjenog raspona klijent svako od dva polja piše samo ako ga bar jedan takav atom u rasponu ima: tada ga pišu svi (ostali s `null`), inače nijedan. `form` i `id` se pritom gledaju svaki za sebe. Replay uz to prima i raspon u kojem su prazna polja napisana. Vrijednost koju dokument ima nikad se ne smije izostaviti.

### 11.2 Nepotpun izvor: v5, bez v6

Odjeljak 2.12 mijenja zatvoreni zapis izvora, ali ulazi u v5 bez nove verzije, jer nijedan rad i nijedan objavljeni klijent još ne ovise o starom obliku:

- rad v5 može započeti samo `app.open_student_work` s `maxWorkSchemaVersion: 5`, od migracije `20261228210000`; nijedna objavljena inačica WEB-a to polje ne šalje;
- objavljeni paketi ugovora nose `document/format-v5.json`, koji o izvorima ne govori ništa;
- jedini drugi čitač v5 je WEB-ov validator. Izvor iz odjeljka 2.12 odbija i rad ne otvara, pa ništa ne prepisuje.

Zato vrijedi redoslijed: WEB prvo preuzima čitač izvora i ispis iz ovog odjeljka, a tek onda šalje `maxWorkSchemaVersion: 5`. Nakon prvog rada v5 u uporabi ovakva promjena više nije moguća bez nove verzije ili prethodne nadogradnje svih čitača.

### 11.3 Navod više izvora: v5, bez v6

Odjeljak 2.13 samo dodaje neobavezna polja, pa svaki ranije valjan dokument v5 ostaje valjan s istim bajtovima i hashem. Čitač koji ih ne zna takav rad odbija (`UNKNOWN_FIELD`) i ništa ne prepisuje. Zato bez nove verzije vrijedi isti razlog i isti uvjet kao u odjeljku 11.2: WEB prvo preuzima čitač i ispis navoda, a tek onda šalje `maxWorkSchemaVersion: 5` i nova polja.

`purpose` (R-190) ulazi po istom pravilu od ugovora API-ja 1.524.0. Baza se ne mijenja, a klijent ga šalje tek kad ga poslužitelj prima. Klijent koji ga ne poznaje takav rad ne otvara za uređivanje i polje ne ispušta (odjeljak 11.1, točka 7).

### 11.4 Oblikovanje odlomka i teksta te odjeljci: v5, bez v6

Odjeljci 2.18 do 2.26 i 3 samo dodaju neobavezna polja, oznake i prijelom retka, pa svaki ranije valjan dokument v5 ostaje valjan s istim bajtovima, hashem i potpisom. Zlatni vektori zapisani prije ovog dodatka nisu mijenjani i to dokazuju. Baza se ne mijenja. Redoslijed:

1. ugovor, validator, čitač koraka i replay: prvo 2.18 i 3, zatim 2.19 do 2.22;
2. izvoz u Word i PDF: prvo sve osim `section`, zatim dva nova oblika numeriranog popisa, `(i)` i `1.1` (ugovor API-ja 1.523.0), pa `section`;
3. uvoz iz Worda. Oblike `(i)` i 1.1 čitaju `imports/review-full` i `imports/preview-full`; stariji pregledi uvoza ta dva oblika ne objavljuju, pa `(i)` i dalje daju kao i., a 1.1 kao 1. Ostalo iz 2.18 do 2.22 uvoz tek treba čitati.

Prijelom retka (2.23) ulazi u ugovor, korake i izvoz odjednom, od ugovora API-ja 1.528.0. Tako i stilovi odlomka (2.24), od 1.529.0; uvoz iz Worda je zaseban korak.

WEB polja i oznake prvo čita i čuva, a šalje ih tek kad je spojen izvoz tog polja iz koraka 2. Točka 7 odjeljka 11.1 (nepoznato polje) vrijedi i ovdje, i za nepoznatu oznaku i nepoznat čvor.

### 11.5 Makroi formula: v5, bez v6

Odjeljak 2.27 dodaje neobavezno polje i korak, pa svaki ranije valjan dokument v5 i svaki zapis ostaju valjani s istim bajtovima, hashem i potpisom. Baza se ne mijenja. Klijent polje i korak šalje tek kad ih poslužitelj prima (ugovor API-ja 1.594.0), a rad s poljem koje ne poznaje ne otvara za uređivanje (odjeljak 11.1, točka 7).

### 11.6 Notni zapis: v5, bez v6

Odjeljak 2.28 dodaje blok, pa svaki ranije valjan dokument v5 i svaki zapis ostaju valjani s istim bajtovima, hashem i potpisom. Baza se ne mijenja. Klijent blok šalje tek kad ga poslužitelj prima (ugovor API-ja 1.606.0), a rad s blokom koji ne poznaje ne otvara za uređivanje (odjeljak 11.1, točka 7).

### 11.7 Oblik upućivanja i fusnota kao cilj: v5, bez v6

Odjeljak 2.34 samo dodaje neobavezna polja, pa ranije valjani dokumenti i zapisi ostaju valjani s istim bajtovima, hashem i potpisom. Baza se ne mijenja. Redoslijed: WEB polja prima i čuva, zatim ih prima poslužitelj (ugovor API-ja 1.651.0), zatim ih ispisuje izvoz, a tek onda ih sučelje upisuje.

### 11.8 Tabulatori i vodoravna crta: v5, bez v6

`tabStops` je neobavezan ključ, a `horizontalRule` nov blok, pa ranije valjani dokumenti i zapisi ostaju valjani s istim bajtovima, hashem i potpisom. Baza se ne mijenja. Redoslijed: WEB oboje prima i čuva, zatim ih prima poslužitelj (ugovor API-ja 1.656.0), a tek onda ih sučelje upisuje i poziva rute uvoza koje ih vraćaju.

### 11.9 Skupine popisa literature: v5, bez v6

Odjeljak 2.38 dodaje neobavezno polje i korak, pa ranije valjani dokumenti i zapisi ostaju valjani s istim bajtovima, hashem i potpisom. Baza se ne mijenja. Redoslijed: WEB polje prima i čuva, zatim ga prima i ispisuje poslužitelj (ugovor API-ja 1.669.0), a tek onda ga sučelje upisuje.

## 12. Klase ulaza i obavezni testovi

Klase 1 do 67 iz ugovora v2 do v4 vrijede i za v5, uz zamjenu verzije (zlatni vektori v4 preimenovani u verziju 5 daju isti ishod, osim razine 3 i polja `start` na `orderedItem`, koji su u v5 valjani). Novo:

| Klasa | Ulaz                                                                                                                                                                                                                                                                                                                                                   | Ishod                                                                                                                                                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 68    | v5 bez `sources`; s nepoznatim ključem; `schemaVersion` `"5"`, `5.5`, `6`                                                                                                                                                                                                                                                                              | `SOURCES_NOT_ARRAY`, `UNKNOWN_FIELD`, `SCHEMA_VERSION_INVALID`                                                                                                                                                                                                                                       |
| 69    | `align` sa svakom vrijednošću, u okviru, uz `indent` i `variantGroup`; `"LEFT"`, `"centre"`, `""`, `null`; na drugom bloku                                                                                                                                                                                                                             | prihvat; `PARAGRAPH_ALIGN_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                                                  |
| 70    | `indent` od 0 do 5, u okviru; `-0`, `-1`, `6`, `1.5`, `"1"`, `null`, `true`; na drugom bloku                                                                                                                                                                                                                                                           | prihvat; `PARAGRAPH_INDENT_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                                                 |
| 71    | `level` od 0 do 8; `9`, `-1`, `1.5`, `null`                                                                                                                                                                                                                                                                                                            | prihvat; `LIST_LEVEL_INVALID`                                                                                                                                                                                                                                                                        |
| 72    | `strike` u svakom tekstnom bloku, s ostalim oznakama; krivi redoslijed, dvaput, kao objekt; u bloku koda; u `content` fusnote                                                                                                                                                                                                                          | prihvat; `MARKS_UNSORTED`, `MARKS_DUPLICATE`, `MARK_INVALID`; `CODE_CONTENT_INVALID`; `FOOTNOTE_CONTENT_INVALID`                                                                                                                                                                                     |
| 73    | dokument v4 (i v1 do v3) s `align`, `indent`, `strike` ili razinom iznad 2                                                                                                                                                                                                                                                                             | `UNKNOWN_FIELD`, `MARK_INVALID`, `LIST_LEVEL_INVALID`                                                                                                                                                                                                                                                |
| 74    | v5 revizija nula; zlatni vektori v5 (`golden-vectors-v5.json`)                                                                                                                                                                                                                                                                                         | JCS i SHA-256 jednaki zapisanima                                                                                                                                                                                                                                                                     |
| 75    | korak v5: `align`, `indent` i `level` kao `null` i kao vrijednost, nevaljani, na drugom čvoru; `strike` u sliceu i u `addMark`                                                                                                                                                                                                                         | prihvat; `invalid_value`; `unknown_field`; prihvat                                                                                                                                                                                                                                                   |
| 76    | potrošači iz odjeljka 8; `align: "left"` i `indent: 0` prema odsutnom polju                                                                                                                                                                                                                                                                            | ishod iz tablice; nisu jednaki                                                                                                                                                                                                                                                                       |
| 77    | `alt` do 500 kodnih točaka, bez privitka, uz `title`; `""`, razmak na rubu, 501, `null`, broj; na tablici                                                                                                                                                                                                                                              | prihvat; `IMAGE_ALT_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                                                        |
| 78    | `columnWidths` s točnim zbrojem, jednake, s najužim stupcem; krivi broj, drugi zbroj, `9`, decimala, `null`; na slici; uz nevaljan `rows`                                                                                                                                                                                                              | prihvat; `TABLE_COLUMN_WIDTHS_INVALID`; `UNKNOWN_FIELD`; samo `TABLE_ROWS_INVALID`                                                                                                                                                                                                                   |
| 79    | `wrap: true` lijevo i desno, svaka širina; `false`, `null`, `"left"`; uz `center`; uz `landscape`                                                                                                                                                                                                                                                      | prihvat; `IMAGE_WRAP_INVALID`                                                                                                                                                                                                                                                                        |
| 80    | `chartSource` sve četiri vrste, tablica koje nema u dokumentu; bez polja, druga vrsta, velika slova, kratak hash; višak ključa                                                                                                                                                                                                                         | prihvat; `IMAGE_CHART_SOURCE_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                                               |
| 81    | dokument i korak v4 s bilo kojim od četiri polja; korak v5 s poljem, s `null`, na drugom čvoru                                                                                                                                                                                                                                                         | `UNKNOWN_FIELD`, `unknown_field`; prihvat, `invalid_value`, `unknown_field`                                                                                                                                                                                                                          |
| 82    | `widthPercent` 20 i 99; 100, 19, decimala, `null`; najuži stupac točno na 5 posto i ispod, s `columnWidths` i bez njih                                                                                                                                                                                                                                 | prihvat; `TABLE_WIDTH_INVALID`                                                                                                                                                                                                                                                                       |
| 83    | `align` `center` i `right` uz širinu; `left`, bez širine, druga vrijednost                                                                                                                                                                                                                                                                             | prihvat; `TABLE_ALIGN_INVALID`                                                                                                                                                                                                                                                                       |
| 84    | `rowHeights` i `columnAligns` uz dodan, obrisan i premješten redak i stupac te spojene ćelije; krivi broj članova; same nule, sami `left`; izvan raspona                                                                                                                                                                                               | prihvat; `TABLE_ROW_HEIGHTS_INVALID`, `TABLE_COLUMN_ALIGNS_INVALID`                                                                                                                                                                                                                                  |
| 85    | polja 2.8 do 2.11 u v4; u koraku v5 s vrijednosti, s `null`, na slici; raspon potpisan shemom bez njih                                                                                                                                                                                                                                                 | `UNKNOWN_FIELD`; prihvat, `invalid_value`, `unknown_field`; prihvat                                                                                                                                                                                                                                  |
| 86    | v5 izvor bez svakog polja osim `id`, `type`, `title`; bez jednog od ta tri; prazan tekst, prazan niz, `null`                                                                                                                                                                                                                                           | prihvat; `SOURCE_FIELD_MISSING`; šifra tog polja                                                                                                                                                                                                                                                     |
| 87    | svako novo polje na granici i preko nje, u svakoj vrsti; polje druge vrste; spremljena oznaka                                                                                                                                                                                                                                                          | prihvat; šifra iz 2.12; `UNKNOWN_FIELD`                                                                                                                                                                                                                                                              |
| 88    | nepotpun izvor i novo polje u dokumentu i koraku v4; u koraku i replayu v5                                                                                                                                                                                                                                                                             | `SOURCE_FIELD_MISSING`, `UNKNOWN_FIELD`, `invalid_value`; prihvat                                                                                                                                                                                                                                    |
| 89    | ispis nepotpunog izvora u svakom stilu, u Wordu i ODT-u                                                                                                                                                                                                                                                                                                | stavka s oznakom; potpun izvor bez nje                                                                                                                                                                                                                                                               |
| 90    | navod sa svim poljima iz 2.13, u tekstu i u fusnoti; `also` s 1 i 19 članova, isti izvor dvaput; svako polje na granici                                                                                                                                                                                                                                | prihvat                                                                                                                                                                                                                                                                                              |
| 91    | `locatorKind` bez `locator`, uz razmak na rubu, druga vrijednost; prazan, predug i neuredan `prefix` i `suffix`; `suppressAuthor: false`; `null`                                                                                                                                                                                                       | šifra iz 2.13                                                                                                                                                                                                                                                                                        |
| 92    | `also` prazan, s 20 članova, nije niz; član s `type`, `rq`, `also` ili bez `sourceId`                                                                                                                                                                                                                                                                  | `CITATION_ALSO_INVALID`; `UNKNOWN_FIELD`, `CITATION_SOURCE_ID_INVALID`                                                                                                                                                                                                                               |
| 93    | polja 2.13 u v2 do v4; u koraku v5 s vrijednosti i s `null`; raspon potpisan shemom bez njih, s vrijednosti i bez nje                                                                                                                                                                                                                                  | `UNKNOWN_FIELD`; prihvat, `invalid_value`; prihvat bez vrijednosti, inače `removed_range_hash`                                                                                                                                                                                                       |
| 94    | ispis navoda iz 2.13 u svakom stilu, u Wordu, ODT-u i brzom putu; navod bez novih polja                                                                                                                                                                                                                                                                | tablica iz 2.13; isti tekst kao u v4                                                                                                                                                                                                                                                                 |
| 95    | `verticalAlign` `center` i `bottom`; `top`, `null`, druga vrijednost                                                                                                                                                                                                                                                                                   | prihvat; `TABLE_VERTICAL_ALIGN_INVALID`                                                                                                                                                                                                                                                              |
| 96    | `cellAligns` s jednim i s oba poravnanja, jednak stupcu ili tablici, na prvoj ćeliji spajanja, na svih 3000 ćelija                                                                                                                                                                                                                                     | prihvat                                                                                                                                                                                                                                                                                              |
| 97    | `cellAligns` prazan, izvan tablice, dvaput, bez reda, na pokrivenoj ćeliji, bez poravnanja, `null`; višak ključa                                                                                                                                                                                                                                       | `TABLE_CELL_ALIGNS_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                                                         |
| 98    | promjena stupca ili cijele tablice uz iznimku ćelije                                                                                                                                                                                                                                                                                                   | prihvat, iznimka ostaje                                                                                                                                                                                                                                                                              |
| 99    | polja 2.14 i 2.15 u v4; u koraku v5 s vrijednosti, s `null`; raspon potpisan shemom bez njih                                                                                                                                                                                                                                                           | `UNKNOWN_FIELD`; prihvat, `invalid_value`; prihvat                                                                                                                                                                                                                                                   |
| 100   | `listStyle` sa svakom vrijednošću na svojoj vrsti stavke; oblik druge vrste, nepoznata riječ, `null`; na odlomku                                                                                                                                                                                                                                       | prihvat; `LIST_STYLE_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                                                       |
| 101   | `start` `1` i `32767`; `0`, `32768`, decimala, tekst, `null`; na `bulletItem`                                                                                                                                                                                                                                                                          | prihvat; `LIST_START_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                                                       |
| 102   | polja 2.16 i 2.17 u v4; u koraku v5 s vrijednosti i s `null`; raspon potpisan shemom bez njih, s vrijednosti i bez nje                                                                                                                                                                                                                                 | `UNKNOWN_FIELD`; prihvat; prihvat bez vrijednosti, inače `removed_range_hash`                                                                                                                                                                                                                        |
| 103   | promjena samo oblika ili broja u usporedbi i u zapisu nastanka                                                                                                                                                                                                                                                                                         | `formatting: true`, bez napisanog i obrisanog teksta                                                                                                                                                                                                                                                 |
| 104   | izvoz: dva susjedna popisa, podrazina sa svojim `start` i bez njega; dokument bez polja                                                                                                                                                                                                                                                                | točni brojevi i oznake; isto kao prije                                                                                                                                                                                                                                                               |
| 105   | izvoz: `start` `32767` i stavka iza njega; slovni oblik na 780 i 781; mnogo stavki s najvećim brojem                                                                                                                                                                                                                                                   | 32767 pa 1; 30 puta z pa a; ograničena duljina oznake                                                                                                                                                                                                                                                |
| 106   | `layout` na svakom od pet blokova, sa svakim ključem i na svakoj granici; prazan, `null`, preko granice, `-0`, decimala, tekst; višak ključa; na bloku koda i prijelomu stranice                                                                                                                                                                       | prihvat; `LAYOUT_INVALID`, `LAYOUT_VALUE_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                                   |
| 107   | `border` sa svakom crtom i debljinom; strane prazne, dvaput ili krivim redom; nepoznata crta; boja kodom                                                                                                                                                                                                                                               | prihvat; `LAYOUT_BORDER_INVALID`                                                                                                                                                                                                                                                                     |
| 108   | nove oznake sa svakom vrijednošću i zajedno; krivi red, dvaput; `underline` uz `underlineStyle`; `single` bez boje; `twips` `0`; u bloku koda i fusnoti                                                                                                                                                                                                | prihvat; `MARKS_UNSORTED`, `MARKS_DUPLICATE`; `MARKS_EXCLUSIVE`; `MARK_ATTRIBUTE_INVALID`; kao klasa 72                                                                                                                                                                                              |
| 109   | `layout` i nove oznake u v1 do v4; u koraku v5 s vrijednosti i s `null`; raspon potpisan shemom bez `layout`, s vrijednosti i bez nje                                                                                                                                                                                                                  | `UNKNOWN_FIELD`, `MARK_INVALID`; prihvat; prihvat bez vrijednosti, inače `removed_range_hash`                                                                                                                                                                                                        |
| 110   | `marker` slovo, broj, interpunkcija, simbol; prazan, razmak, dva znaka, spojni i kontrolni znak, `null`; `checked` `true` i `false`; `null`, broj, tekst; na `orderedItem`                                                                                                                                                                             | prihvat; `LIST_MARKER_INVALID`, `LIST_CHECKED_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                              |
| 111   | `definition` obje vrijednosti, u okviru; druga riječ, `null`; na stavci popisa                                                                                                                                                                                                                                                                         | prihvat; `PARAGRAPH_DEFINITION_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                                             |
| 112   | `section` cijel, sa svakim ključem i na svakoj granici, s praznim zaglavljem; prazan, `null`; preko granice; 9 dijelova, prazno mjesto, 201 znak, novi redak; višak ključa; na odlomku                                                                                                                                                                 | prihvat; `SECTION_INVALID`; `SECTION_VALUE_INVALID`; `SECTION_RUNNING_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                      |
| 113   | polja 2.19 do 2.22 u v4; u koraku v5 s vrijednosti i s `null`; raspon potpisan shemom bez njih, s vrijednosti i bez nje                                                                                                                                                                                                                                | `UNKNOWN_FIELD`; prihvat; prihvat bez vrijednosti, inače `removed_range_hash`                                                                                                                                                                                                                        |
| 114   | `purpose` na prvom izvoru i na članu `also`; prazan, druga riječ, `null`; u v4 i koraku v4; raspon potpisan prije polja, s vrijednosti i bez nje; ispis u svakom stilu                                                                                                                                                                                 | prihvat; `CITATION_PURPOSE_INVALID`, u koraku `invalid_value`; `UNKNOWN_FIELD`, `unknown_field`; `removed_range_hash` ako dokument ima vrijednost, inače prihvat; isti tekst kao bez polja                                                                                                           |
| 115   | svaka dodana vrsta samo s naslovom i sa svim poljima; bez traženih polja; ista u v2 do v4; nepoznata vrsta                                                                                                                                                                                                                                             | prihvat; `missingSourceFields`; `SOURCE_TYPE_INVALID`                                                                                                                                                                                                                                                |
| 116   | tekst svakog polja na granici i preko nje; prazan, `null`; polje druge vrste; `url` na knjizi                                                                                                                                                                                                                                                          | prihvat; `SOURCE_FIELD_INVALID`; `UNKNOWN_FIELD`                                                                                                                                                                                                                                                     |
| 117   | `thesisKind`, `celex`, `eli`, `ecli`, datumi i `interviewer` ispravni i neispravni                                                                                                                                                                                                                                                                     | prihvat; šifra iz 2.12.1                                                                                                                                                                                                                                                                             |
| 118   | korak `sourceSet` i `sourceRemove` s dodanom vrstom u replayu; ista vrsta u upisu rada i u koraku evidencije                                                                                                                                                                                                                                           | isti hash kao prije koraka; odbijanje prije pohrane                                                                                                                                                                                                                                                  |
| 119   | ispis svih dodanih vrsta u svakom stilu, u Wordu i ODT-u, sa svim poljima i samo s naslovom                                                                                                                                                                                                                                                            | nijedan navod ni stavka kao izgubljen izvor; oznaka samo gdje nešto nedostaje                                                                                                                                                                                                                        |
| 120   | `hardBreak` u svakom od pet blokova i u okviru, prvi, zadnji i dvaput zaredom; u kodu, u fusnoti, s `marks`; u v4 i koraku v4; brisanje; oznaka preko cijelog retka; izvoz u sva tri oblika                                                                                                                                                            | prihvat; `CODE_CONTENT_INVALID`, `FOOTNOTE_CONTENT_INVALID`, `UNKNOWN_FIELD`; `INLINE_TYPE_INVALID`, `invalid_node`; hash raspona s prijelomom; prijelom bez oznake; novi redak                                                                                                                      |
| 121   | `paragraphStyles` s 1 i 50 stilova; prazan, 51, `null`; isti `id` ili ime dvaput, nevaljano ime, druga oznaka, višak ključa; `style` na odlomku, u okviru, bez stila u popisu, uz `definition`, na drugom bloku; u v4 i koraku v4; `paragraphStylesSet` postavlja, mijenja i uklanja, s krivim hashem i bez njega; raspon potpisan bez `style`; izvoz  | prihvat; `PARAGRAPH_STYLES_INVALID`; šifra iz 2.24, `UNKNOWN_FIELD`; prihvat, `PARAGRAPH_STYLE_INVALID`, `UNKNOWN_FIELD`; `UNKNOWN_FIELD`, `unknown_step_type`, `unknown_field`; prihvat, `removed_range_hash`, `removed_range_record`; prihvat samo bez vrijednosti; imenovani stil u Wordu i ODT-u |
| 122   | `lineStyle` `noVertical`; `all`, `null`, druga riječ; `note` od 1 i 1000 kodnih točaka; prazna, 1001, novi redak, razmak na rubu, `null`; u v4; u koraku v5; raspon potpisan shemom bez njih; izvoz sa i bez polja                                                                                                                                     | prihvat; `TABLE_LINE_STYLE_INVALID`; prihvat; `TABLE_NOTE_INVALID`; `UNKNOWN_FIELD`; prihvat ili `invalid_value`; prihvat bez vrijednosti, inače `removed_range_hash`; bez polja isti bajtovi kao prije                                                                                              |
| 123   | `formulaMacros` s 1 i 100 članova; prazan, 101, `null`; ime bez `\`, s brojkom, od 33 slova, dvaput, `\def`; `args` -1, 10, `null`, odsutan; tijelo prazno, 501, `#2` uz jedan argument, neuparena zagrada, `%`, poziv makroa s popisa, svaka odbijena naredba; u v4; korak: postavi, zamijeni, ukloni, bez hasha, s krivim hashem, bez promjene, u v4 | prihvat; `FORMULA_MACROS_INVALID`; `FORMULA_MACRO_NAME_INVALID`; `FORMULA_MACRO_ARGS_INVALID`; `FORMULA_MACRO_BODY_INVALID`; `UNKNOWN_FIELD`; prihvat, a nakon uklanjanja isti bajtovi kao prije; `removed_range_record`, `removed_range_hash`, `not_canonical`, `unknown_step_type`                 |
| 124   | `music` s obje vrste zapisa, s opisom i bez njega; `source` od 20 000 i 20 001 kodne točke, prazan, samo od praznina, s CRLF i tabulatorom; opis prazan, 501, `null`, razmak na rubu; višak ključa; u okviru; u v4; korak: umetni, zamijeni, obriši, s krivim hashem, u v4; izvoz u sva tri oblika                                                     | prihvat s istim bajtovima; `MUSIC_SOURCE_INVALID`; `MUSIC_CAPTION_INVALID`; `UNKNOWN_FIELD`; odbijanje; isti hash kao prije koraka; zapis kao tekst ispod retka koji ga imenuje                                                                                                                      |
| 125   | `form` sa svakom vrijednosti; `full`, prazan, `null`; `id` fusnote sa i bez `content`; prazan, `null`, isti kao blok ili druga fusnota, u drugom odlomku; u v4 i koraku v4; upis, promjena i uklanjanje zamjenom; raspon s jednom vrijednosti i bez nje                                                                                                | prihvaćeno kako je zapisano; točna šifra i put; raspon valjan samo kad nijedna vrijednost nije izostavljena                                                                                                                                                                                          |
| 126   | `tabStops` sa svakim `align` i `leader`, na 1 i 31 680; prazan, 21, `null`, jednaka i padajuća mjesta, 0, 1,5, 31 681, druga riječ, `leader: null`, višak ključa; `horizontalRule` na vrhu, u okviru, s viškom ključa, u v4 i koraku v4; umetanje i brisanje crte; stil s tabulatorima i odlomak s drugima; izvoz u Word, ODT i PDF te ponovni uvoz    | prihvat kako je zapisano; `LAYOUT_TAB_STOPS_INVALID`; `UNKNOWN_FIELD`; odbijanje; `NODE_TYPE_INVALID`, `invalid_node`; isti hash kao prije koraka; iste vrijednosti nakon izvoza i uvoza                                                                                                             |
| 127   | `bibliographyGroups` s jedinom vrijednosti i s drugom, praznom i `null`; u v4; korak postavljanja, uklanjanja i bez promjene; popis sa sve četiri skupine i s praznima, u svakom stilu, u Wordu, ODT-u i PDF-u                                                                                                                                         |

Uz to fast-check svojstva: valjan dokument v4 preimenovan u 5 je valjan dokument v5 s istim bajtovima; provjera je idempotentna; dokument v4 s poljem ili oznakom iz ovog ugovora v4 odbija točnom šifrom, a isti preimenovan u 5 prihvaća; nad pokvarenim dokumentom v4 obje verzije daju iste pogreške. Generatori i vektori koriste samo izmišljene podatke.

## Za klijenta

- Konstante v5 objavljene su kao `@ductura/contracts/document/format-v5.json` (izvor `server/contracts/routes/document-format-v5.json`, čitač `readDocumentFormatV5`): `format` `ductura-document-format-v5`, `schemaVersion`, `stepFormat`, `paragraphAlignments`, `maxParagraphIndent`, `listLevels`, `orderedListStyles`, `bulletListStyles`, `maxListStart`, `maxImageAltCodePoints`, `columnWidthUnit`, `minColumnWidth`, `minTableWidthPercent`, `minTableColumnPercent`, `tableAlignments`, `maxRowHeightPt`, `columnAlignments`, `cellVerticalAlignments`, `tableLineStyles`, `maxTableNoteCodePoints`, `maxFormulaMacros`, `maxFormulaMacroNameLetters`, `maxFormulaMacroArgs`, `maxFormulaMacroBodyCodePoints`, `refusedMacroCommands`, `musicNotations`, `maxMusicSourceCodePoints`, `maxMusicCaptionCodePoints`, `chartKinds`, `crossReferenceForms`, `colors`, `underlineStyles`, `letterSpacingTwips`, `layoutBlocks`, `layoutNumbers`, `layoutFlags`, `tabStopAlignments`, `tabStopLeaders`, `tabStopPositionTwips`, `maxTabStops`, `borderSides`, `borderStyles`, `borderWidthEighths`, `paragraphDefinitions`, `maxParagraphStyles`, `maxParagraphStyleNameCodePoints`, `paragraphStyleMarks`, `sectionPages`, `sectionSlots`, `sectionFields`, `maxSectionParts`, `maxSectionTextCodePoints`, `pageNumberFormats`, `pageNumberStart`, `pageOrientations`, `gutterTwips`, `hardBreakBlocks`, `markOrder` te polja i granice izvora (`sourceRequired`, `sourceOptional`, `sourceTypeFields`, `maxSourceEditionCodePoints`, `maxSourceSeriesCodePoints`, `maxSourceDoiLength`, `maxSourceTranslators`, a za 2.12.1 `sourceTypesNotWritten`, `sourceTypesWithoutStyleRule`, `thesisKinds`, `sourceTextMaxCodePoints`, `maxSourceInterviewers`) i navoda (`citationAddedFields`, `citationLocatorKinds`, `citationPurposes`, `maxCitationAffixCodePoints`, `maxCitationAlso`). Test ih veže za konstante domene, pa se ne mogu razići. Novi izvoz paketa je manja promjena paketa; ugovori ruta se ne mijenjaju. Za polja navoda iz 2.13 `API_VERSION` je 1.492.0, za `purpose` 1.524.0, za `scatter` i `pie` 1.527.0, za prijelom retka 1.528.0, za stilove odlomka 1.529.0, za `lineStyle` i `note` 1.594.0, za `formulaMacros` 1.594.0, za `music` 1.606.0, a za `crossReferenceForms` 1.651.0, a za `tabStop*` 1.656.0.
- Editor v5 zadanu vrijednost ne piše: lijevo poravnanje, uvlaka 0 i razina 0 šalju se kao `null` (odsutno). Tab i Shift+Tab mijenjaju razinu od 0 do 8.
- Zadani oblik popisa i nastavak brojenja isto su `null`. Kad Enter napravi novu stavku, ona preuzima `listStyle`, a `start` ne: prenesen `start` započeo bi novi popis. Kad se obriše ili premjesti prva stavka popisa, klijent `start` prenosi na novu prvu stavku. Promjena vrste stavke briše `start` i oblik druge vrste u istom koraku.
- `layout` nosi samo ono što je student izričito postavio. Kad ukloni zadnji ključ, klijent šalje `layout: null`, ne prazan objekt. Klijent ne upisuje vrijednosti iz profila fakulteta.
- U hashu uklonjenog raspona (`removedSha256`) klijent čija shema zna `layout` piše `layout: null` na svakom od pet čvorova bez njega i `color: null` na `underlineStyle` bez boje, kako ih daje ProseMirror. Atribut `layout` ulazi u shemu tek kad su u njoj sva ranija polja v5 (odjeljak 11.1, točka 8).
- Polja iz 2.19 do 2.22 klijent dodaje u shemu sva odjednom, ne prije `layout`, i u hashu uklonjenog raspona piše ih kao `null` kad ih nema. `section` nosi samo ono što je student postavio; kad ukloni zadnji ključ, klijent šalje `section: null`. Promjena vrste bloka briše polja koja nova vrsta nema u istom koraku.
- Zadano stanje tablice i slike isto se ne piše: jednake širine, slika bez teksta sa strane i prazan opis znače da polja nema. Na atomu se odsutno polje izostavlja, ne šalje se kao `null` (odjeljak 9, točka 5).
- Prijelom retka klijent dodaje u shemu tek poslije polja iz 2.19 do 2.22. Smije stajati samo u blokovima iz `hardBreakBlocks`; pritisak u bloku koda upisuje znak novog retka, a u fusnoti ništa. Čvor `hardBreak` u shemi nema atributa, a oznaku s njega klijent skida prije slanja.
- `style` klijent dodaje u shemu tek poslije svih ranijih polja v5 (`purpose` navoda smije ući i poslije), i u hashu uklonjenog raspona piše ga kao `null` kad ga nema. Kad student obriše stil, klijent šalje popis bez njega; ako je bio zadnji, korak nema `paragraphStyles`. `style` na odlomcima smije ostati, ali klijent ga može i ukloniti istom izmjenom. Promjena odlomka u drugu vrstu bloka briše `style` u istom koraku.
- Dok rad nije v5 (odjeljak 10), klijent šalje dokument i korake verzije revizije nula rada, a polja i oznaku iz ovog ugovora ne šalje.

- Izvor je nepotpun kad mu nedostaje neko polje iz `sourceTypeFields[type].complete`. Klijent to računa pri prikazu i ne šalje.
- Vrstu s popisa `sourceTypesNotWritten` klijent čita i prikazuje, ali je ne nudi za dodavanje. Popis se samo skraćuje i smije biti prazan. Za vrstu s popisa `sourceTypesWithoutStyleRule` prikaz ne kaže da je ispis po pravilu fakulteta ni stila.
- Navod jednog izvora bez dodataka klijent piše kao u v4: bez `also`, bez praznog `prefix` i bez `suppressAuthor: false`. Kad student ukloni prvi izvor, prvi član niza `also` postaje polja navoda.
- Makroe iz `formulaMacros` klijent predaje crtaču formula i sam, s ograničenim brojem razvijanja (KaTeX `maxExpand`) i bez povjerenja (`trust: false`). Popis ne može sam sebe pozvati, ali makro smije nositi ime ugrađene naredbe crtača, npr. `\vec`, pa ugrađena naredba može voditi natrag na njega. Popis `refusedMacroCommands` je bez početnog `\`.

## Poznate granice

- `lineStyle` i `note` uvoz iz Worda ne čita, pa rad izvezen u Word i ponovno uvezen ima pune crte, a bilješku kao odlomak.
- `prefix` i `suffix` su običan tekst, bez kurziva. Tekst u njima ne ulazi u broj riječi.
- Navod više izvora u ispisu nije presložen po abecedi ni po godini, ni kad to stil traži; izvori istog autora se ne sažimaju u `(Alfa, 2019, 2020)`.
- Samo jedna vrsta mjesta po izvoru: „čl. 5. st. 2.” piše se kao `article` s tekstom `5. st. 2.`.
- Odsutno polje izvora znači „nedostaje”. Dokument ne razlikuje izvor koji stvarno nema autora ili godinu od nedovršenog zapisa.
- DOI, ISBN, izdanje, prevoditelja i niz nijedan stil još ne ispisuje, kao ni datum pristupa i stranice izvan vrsta koje ih imaju u v4.
- Dodane vrste (2.12.1) ispisuju samo dijelove iz tablice i `url`; stranice i ostala zajednička polja ne. Rute `source-records`, `sources` i `source-guidance-records` dodane vrste izostavljaju i ne prepisuju; svih petnaest vrsta nose `source-entries` i `source-guidance-entries`. `hasStyleRule: false` u odgovoru znači da stil za vrstu nema pravilo, pa ispis ne slijedi pravilo stila ni fakulteta. Provjera izvora u katalogu, izvoz i uvoz literature dodane vrste još ne nose; dolaze u sljedećem PR-u.
- Granice (uvlaka 5, devet razina) su vlasnikova odluka i izbor ugovora; nisu izmjerene na stvarnim radovima.
- Uvlaka je broj koraka, ne mjera: širinu koraka određuje prikaz i izvoz (PR 3).
- Zapis s poljem i bez njega daje dva hasha za isti prikaz (odjeljak 2.2), kao `level: 0` u v4.
- Slika bez `alt` ne kaže je li ukrasna ili joj opis samo nedostaje.
- Brisanje ili kopiranje tablice pod novim `id` ostavlja `chartSource` bez cilja; to je valjan dokument.
- Rimska oznaka iznad 19 000 može imati više od 31 znaka (najviše 45), koliko Word navodi kao granicu; takav popis u Wordu nije provjeren.
- Oznaka 1.1 čije više razine u Wordu treba ispisati doslovno (viša razina ima drugi oblik), a s njima je dulja od 31 znaka, u Wordu prikazuje brojeve koje Word sam broji. Za to trebaju vrlo veliki brojevi na više razina. Word sam nije isproban ni za jedan oblik 1.1; provjeren je LibreOffice.
- `layout`, polja iz 2.19 do 2.22 i nove oznake iz odjeljka 3 usporedba verzija još ne prikazuje, a uvoz od njih čita samo `smallCaps`, `textColor`, `letterSpacing` i `highlight`; `section` nose Word i PDF iz njega, a ODT i PDF u paketu za Merlin još ne (odjeljak 11.4).
- Vlastiti znak jednak ugrađenom, npr. `marker: "•"`, u Wordu se ne razlikuje od oblika iz `listStyle`.
- PDF u paketu za Merlin ima ugrađeno pismo s ograničenim skupom znakova, pa `marker` kojeg nema ispisuje kao „?”. DOCX u istom paketu nosi pravi znak.
- Dvostruki obrub u ODT-u ukupno je širok koliko je zadano, a u Wordu je toliko široka svaka crta, pa je u ODT-u tanji.
- Znak iz više kodnih točaka, npr. simbol s bojom kože, ne može biti `marker`.
- Usporedba verzija promjenu između numerirane i nenumerirane stavke i promjenu razine ne javlja, kao ni prije.
- Prijelom retka, tabulatore i vodoravnu crtu iz Worda čitaju samo `imports/review-file` i `imports/preview-file`; starije rute prijelom i tabulator navode kao izgubljene (`lineBreak`, `tab`). Prijelom retka u ćeliji tablice i fusnoti i dalje je razmak. Uvoz iz ODT-a ne daje v5.
- PDF u paketu za Merlin tabulator ispisuje kao razmak i ne poštuje `tabStops`. Tekst starijih radova koji u sebi već ima znak novog retka ostaje kakav je i ne pretvara se u prijelom.
- Vlastite stilove odlomka uvoz iz Worda još ne čita, a usporedba verzija ne prikazuje njihovu promjenu.
- Odlomak može zamijeniti vrijednost stila, ali za sjenčanje i okvir stila nema zapisa „bez njih”; za to treba drugi stil. Isto vrijedi za oznake teksta: podebljanje iz stila na dijelu odlomka ne može se skinuti.
- Uvoz DOCX-a i ODT-a ne čita poravnanje, uvlaku, ni precrtano. Pregledi s popisima (v5) ih ne šalju jer ih oblik njihova odgovora nema; pregled bez spremanja ih navodi u `formattingOmitted`.
- Oblik i početni broj popisa čitaju samo pregledi `work.imports.preview-lists.post` i `work.imports.review.post` (DOCX); ostali putovi daju blokove v2 ili v4 (odjeljak 8), i u radu v5.
- Formula koja poziva makro iz `formulaMacros` u Wordu je jednadžba, jednaka onoj bez makroa. Kao LaTeX ostaje kad se ne može pretvoriti: poziv bez argumenta, nepoznata naredba ili formula prevelika nakon razvijanja. ODT i PDF za Merlin svaku formulu ispisuju kao LaTeX. `rad.txt` ne ispisuje popis makroa.
- Notni zapis se u izvozu ne crta kao crtovlje, nego se ispisuje kao tekst. PDF u paketu za Merlin više razmaka i tabulator ispisuje kao jedan razmak, a znak kojeg nema u pismu kao „?”; DOCX i `rad.json` nose točan zapis.

- `rad.txt` i PDF paketa za Merlin nemaju broj stranice cilja, pa `page` ispisuju u punom obliku. U Wordu se broj stranice upisuje pri otvaranju ili osvježavanju polja; dotad na njegovu mjestu stoji „?”.

## Otvorena pitanja

- Oznake razina popisa 3 do 8 i zapis numeriranja u DOCX-u: PR 3 (vlasnik je odobrio `numbering.xml` i za izvoz v4, c.7859574659).

## Što bi ovaj ugovor moglo oboriti na reviewu?

- Dva zapisa istog prikaza (odsutno i zadano) i to da ih `contentEqual` ne izjednačuje.
- Zajednički validator v4 i v5: promjena pravila v4 mijenja i v5; svojstva iz odjeljka 12 drže da se v4 ne mijenja.
- Stroga pravila `wrap` prema `align` i `landscape`: klijent koji promijeni samo jedno od njih dobiva odbijen korak.
- Četiri polja u v5 bez nove verzije: poslužitelj koji ih ne zna odbija ih kao `UNKNOWN_FIELD`, pa redoslijed iz odjeljka 11.1 nije proizvoljan.
- Tvrdnja iz odjeljka 11.2 da još nema rada v5 izvedena je iz migracija, objava i koda WEB-a, ne upitom nad stvarnom bazom.
- Odbijanje v5 u izvozu i na ruti uživo do PR-a 2 i 3, umjesto tihog čitanja kao v4.
