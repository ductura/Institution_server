# Dokument v5: precrtano, poravnanje i uvlaka odlomka, popis do devet razina

ED-OGL-POPISI-SRV, `Risk: critical`. Ovaj ugovor je nasljednik [`document-schema-v4.md`](document-schema-v4.md) (dalje „ugovor v4”) i opisuje samo razliku prema njemu. Sve što ovdje nije rečeno vrijedi kako piše u ugovoru v4, a preko njega u ugovoru v3 i Ductusovu ugovoru v2. Određuje dokument v5, format koraka `ductus-edit-steps-v5`, v5 reviziju nula i datoteku konstanti za klijenta. Kod dolazi u tri PR-a iz odjeljka 11.

Izvori:

- vlasnikove odluke 19. 12. 2026. (Ductus#2074, c.7859409946 i c.7859574659): v5 = v4 uz oznaku precrtanog teksta, poravnanje i uvlaku odlomka te razinu stavke popisa od 0 do 8; radovi v4 ostaju v4, bez pretvorbe; glavna verzija ugovora 6.0.0 odobrena je za PR 2 (odjeljak 11);
- ugovor v4 u cijelosti, osobito odjeljci 2.3 (razina stavke), 3 (oznake), 9 (koraci) i 10 (revizija nula);
- postojeći kod: `server/domain/document/{schema,validate,validate-v4,validate-marks-v4,edit-step,revision-zero,equality,normalize,text-blocks,word-count,consumers-v4}.ts`.

Gdje ugovor provodi odluku tehničkim izborom, uz pravilo piše „izbor ugovora”.

## Invarijanta

Kao u ugovoru v4: dokument v5 je jedan JCS (RFC 8785) objekt čiji SHA-256 pokriva sve, uključujući nova polja i oznaku. Rad ima jednu verziju od revizije nula do predaje. Radovi v1 do v4 ostaju bajt-jednaki i valjani: nijedan put ih ne pretvara u v5. Dokument v4 koji nosi polje ili oznaku iz ovog ugovora nije valjan dokument v4.

## 1. Gornja razina

- `schemaVersion` je JSON broj `5`; ključevi, `sources`, `cover` i granica od 2 MiB kao u v4.
- `DOCUMENT_BLOCK_TYPES_BY_VERSION` dobiva `5` s istim skupom blokova kao `4`. Taj `Map` ostaje jedini popis prihvaćenih verzija.
- `validateVersionedDocument` i `verifyVersionedDocumentSnapshot` čitaju dokument po njegovoj verziji: `4` po ugovoru v4, `5` po ovom ugovoru. Jedan validator (`validateRichDocument(doc, version)`) služi obje verzije, pa se pravila v4 ne mogu razići. `validateDocument` i dalje prima samo v1.
- Nove šifre dodane su na kraj popisa (`VALIDATION_ERROR_CODES`): `PARAGRAPH_ALIGN_INVALID`, `PARAGRAPH_INDENT_INVALID`.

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

Polje iz ugovora v4, odjeljak 2.3, s proširenim rasponom: JSON cijeli broj od `0` do `8` (`LIST_LEVELS = 9` razina). Sve ostalo (`-1`, `9`, `1.5`, `-0`, `"1"`, `null`, `true`) daje `LIST_LEVEL_INVALID`, a na drugom bloku `UNKNOWN_FIELD`. U v4 granica ostaje `2`. Numeriranje po razini i oznake prve tri razine kao u v4; oznake razina 3 do 8 određuje PR 3 (izvoz) i prikaz.

## 3. Oznaka precrtanog teksta (`strike`)

| Oznaka    | Zapis      | Pravilo atributa |
| --------- | ---------- | ---------------- |
| precrtano | `"strike"` | nema             |

- Kanonski redoslijed v5 (`MARK_V5_ORDER`): `bold`, `italic`, `underline`, `strike`, `sup`, `sub`, `highlight`, `lang`, `link`, `paste`, `imported`. Krivi redoslijed daje `MARKS_UNSORTED`, dvaput `MARKS_DUPLICATE`, a `{"type": "strike"}` `MARK_INVALID`, kao svaka oznaka bez atributa u v4.
- `strike` smije stajati gdje i oznake oblikovanja v4: na tekstu u `paragraph`, `heading`, `bulletItem`, `orderedItem` i `quote`. U `codeBlock` ne (`CODE_CONTENT_INVALID`), a ni u `content` fusnote (`FOOTNOTE_CONTENT_INVALID`): skup oznaka fusnote ostaje onaj iz ugovora v4, odjeljak 3.3.
- `ADJACENT_TEXT_SAME_MARKS` razlikuje tekst sa `strike` i bez nje.
- U dokumentu v4 i ranije `"strike"` daje `MARK_INVALID`, kao danas.

## 4. do 7. Nepromijenjeno

Blokovi koda, okviri, formule, tablice, slike, unakrsne poveznice i naslovnica pišu se kao u ugovoru v4.

## 8. Potrošači

Čisti potrošači domene čitaju v5 kao v4:

| Potrošač                         | Ishod u v5                                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `normalizeDocument`              | kao v4; `align`, `indent` i `level` ostaju bajt-jednaki; spajanje susjednog teksta uspoređuje i `strike`                                     |
| `documentsEqual`, `contentEqual` | kao v4; obje strane moraju biti iste verzije, pa v4 i v5 nikad nisu jednaki; odsutno nije jednako zadanom (odjeljak 2.2)                     |
| `textBlocksOf`                   | kao v4; poravnanje, uvlaka i razina ne mijenjaju tekst                                                                                       |
| `documentWordCount`              | kao v4                                                                                                                                       |
| `consumers-v4.ts`                | kao v4; kanonske oznake po `MARK_V5_ORDER`, pa se `strike` ne gubi                                                                           |
| prijedlozi suradnje (`apply.ts`) | čista funkcija: izmjenu primjenjuje na dokument iste verzije i ponovno ga provjerava po toj verziji; od PR-a 2 i ruta prima živi dokument v5 |

Od PR-a 2 (odjeljak 11) rad v5 čitaju kao rad v4: replay (`ductus-edit-steps-v5`, revizija nula v5) i rekonstrukcija, provjera lanca i noćna provjera, usporedba verzija, komentari, zapis predaje, riječi po sesiji, otvaranje evidencije (`workSchemaVersion: 5`, bez zaglavlja podcrtanog, kao v4), prihvat uživo, prijedlog i prihvaćanje prijedloga nad živim dokumentom v5, brzi put nastavnika i dodavanje uvezenog dokumenta v4 na kraj rada v5 (rad ostaje v5). Verzija se i dalje uzima iz rada.

I dalje odbijaju, kao prije: izvoz DOCX-a i PDF-a i Merlin (PR 3), dijeljenje podrijetla (`unsupported_format`, kao v4) i uvoz, koji gradi samo v4. Nijedan od njih v5 ne skraćuje tiho na v4.

## 9. Format koraka `ductus-edit-steps-v5`

Format v5 je format v4 (ugovor v4, odjeljak 9) uz ova pravila:

1. **Atributi odlomka.** ProseMirror čvor `paragraph` ima atribute `align`, `indent` i `variantGroup`, svaki zadano `null`. `null` u koraku znači odsutno polje, pa ga projekcija u dokument izostavlja. Nevaljana vrijednost daje `invalid_value` s putem atributa; `align` ili `indent` na drugom čvoru `unknown_field`.
2. **Razina.** `level` na `bulletItem` i `orderedItem` prima `0` do `8` (ili `null`); izvan raspona `invalid_value`.
3. **Promjena poravnanja, uvlake i razine** je `setNodeMarkup`, dakle `replaceAround`, kao promjena `variantGroup` u v4.
4. **Precrtano.** `addMark` i `removeMark` rade i sa `strike`. Oznaka `strike` u sliceu bloka koda ili u `content` fusnote daje `invalid_node`.
5. **Izbor formata.** `parseEditSteps` prima pet formata (`ductus-edit-steps-v1` do `-v5`) i za nepoznat vraća `unsupported_format`. Format v4 i dalje odbija `align` i `indent` (`unknown_field`), `strike` (`invalid_mark`) i razinu iznad 2 (`invalid_value`). Replay nad radom v5 prima samo `ductus-edit-steps-v5`, a nad radom v4 samo `-v4` (PR 2); shema replaya v5 je zasebna, pa stanje jedne verzije ne prolazi replayer druge (`invalid_document`).

## 10. v5 revizija nula; nijedan rad se još ne otvara kao v5

Struktura kao u v4, uz `schemaVersion: 5`:

```
{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":5,"sources":[]}
```

- SHA-256 tih 121 UTF-8 bajta je `f13ed1c53be800bd11a7d111e386241e95aa31220a9b62d9a5d967899d360cba` (izračunato izvan koda, `sha256sum`; istim postupkom dobiva se i zapisani hash v4). Test ga uspoređuje sa zapisanim heksom. Dodaju se `REVISION_ZERO_V5_JCS` i `REVISION_ZERO_V5_SHA256`; konstante v1 do v4 se ne mijenjaju.
- **PR 1 ne mijenja bazu, rute ni ugovore ruta.** PR 2 dodaje funkciju `evidence.revision_zero_document_v5()` (migracija `20261225400000`), tip baze (`server/database/evidence-work-version.ts`) zna verzije 1 do 5, a ruta otvaranja evidencije može vratiti `workSchemaVersion: 5`. Nijedan put još ne stvara rad v5: `app.open_student_work` upisuje reviziju nula kakvu danas upisuje dok je ne promijeni PR 3, a okidač iste verzije odbija svaku snimku čija se verzija razlikuje od verzije revizije nula.
- Prihvat evidencije (`server/evidence/service.ts`) odbija snimku čija verzija nije verzija rada iz konteksta, a prihvat uživo (`server/database/live-state.ts`, `versionAllowed`) prima samo verziju rada (ili v1 ako je ne može pročitati). Izričito odbijanje v5 na ruti uživo (PR 1) uklonio je PR 2. Verzija se uvijek uzima iz rada, nikad od klijenta.
- Izvoz (DOCX, PDF iz snimke, Merlin) v5 izrijekom odbija, umjesto da ga skrati, dok ga PR 3 ne zna zapisati. Brzi put nastavnika od PR-a 2 čita v5 kao v4.
- Nema pretvorbe rada v4 u v5.

## 11. Redoslijed PR-ova

1. **Domena** (ovaj PR): shema, validator, oznaka, potrošači iz odjeljka 8, revizija nula, format koraka, datoteka konstanti za klijenta, ovaj ugovor.
2. **Evidencija, replay i ruta:** replay v5, rekonstrukcija, otvaranje i prihvat; `Literal(5)` u ugovoru rute je glavna promjena (6.0.0, odobreno); migracija s funkcijom v5 revizije nula, pgTAP i test koji veže migraciju za konstante iz odjeljka 10.
3. **Izvoz i otvaranje:** DOCX (`strike`, `w:ind` i `w:jc`, numeriranje), ODT; migracija kojom `app.open_student_work` novi rad otvara kao v5. Spaja se tek kad je WEB editor v5 spojen.

## 12. Klase ulaza i obavezni testovi

Klase 1 do 67 iz ugovora v2 do v4 vrijede i za v5, uz zamjenu verzije (zlatni vektori v4 preimenovani u verziju 5 daju isti ishod, osim razine 3 koja je u v5 valjana). Novo:

| Klasa | Ulaz                                                                                                                           | Ishod                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| 68    | v5 bez `sources`; s nepoznatim ključem; `schemaVersion` `"5"`, `5.5`, `6`                                                      | `SOURCES_NOT_ARRAY`, `UNKNOWN_FIELD`, `SCHEMA_VERSION_INVALID`                                                   |
| 69    | `align` sa svakom vrijednošću, u okviru, uz `indent` i `variantGroup`; `"LEFT"`, `"centre"`, `""`, `null`; na drugom bloku     | prihvat; `PARAGRAPH_ALIGN_INVALID`; `UNKNOWN_FIELD`                                                              |
| 70    | `indent` od 0 do 5, u okviru; `-0`, `-1`, `6`, `1.5`, `"1"`, `null`, `true`; na drugom bloku                                   | prihvat; `PARAGRAPH_INDENT_INVALID`; `UNKNOWN_FIELD`                                                             |
| 71    | `level` od 0 do 8; `9`, `-1`, `1.5`, `null`                                                                                    | prihvat; `LIST_LEVEL_INVALID`                                                                                    |
| 72    | `strike` u svakom tekstnom bloku, s ostalim oznakama; krivi redoslijed, dvaput, kao objekt; u bloku koda; u `content` fusnote  | prihvat; `MARKS_UNSORTED`, `MARKS_DUPLICATE`, `MARK_INVALID`; `CODE_CONTENT_INVALID`; `FOOTNOTE_CONTENT_INVALID` |
| 73    | dokument v4 (i v1 do v3) s `align`, `indent`, `strike` ili razinom iznad 2                                                     | `UNKNOWN_FIELD`, `MARK_INVALID`, `LIST_LEVEL_INVALID`                                                            |
| 74    | v5 revizija nula; zlatni vektori v5 (`golden-vectors-v5.json`)                                                                 | JCS i SHA-256 jednaki zapisanima                                                                                 |
| 75    | korak v5: `align`, `indent` i `level` kao `null` i kao vrijednost, nevaljani, na drugom čvoru; `strike` u sliceu i u `addMark` | prihvat; `invalid_value`; `unknown_field`; prihvat                                                               |
| 76    | potrošači iz odjeljka 8; `align: "left"` i `indent: 0` prema odsutnom polju                                                    | ishod iz tablice; nisu jednaki                                                                                   |

Uz to fast-check svojstva: valjan dokument v4 preimenovan u 5 je valjan dokument v5 s istim bajtovima; provjera je idempotentna; dokument v4 s poljem ili oznakom iz ovog ugovora v4 odbija točnom šifrom, a isti preimenovan u 5 prihvaća; nad pokvarenim dokumentom v4 obje verzije daju iste pogreške. Generatori i vektori koriste samo izmišljene podatke.

## Za klijenta

- Konstante v5 objavljene su kao `@ductura/contracts/document/format-v5.json` (izvor `server/contracts/routes/document-format-v5.json`, čitač `readDocumentFormatV5`): `format` `ductura-document-format-v5`, `schemaVersion`, `stepFormat`, `paragraphAlignments`, `maxParagraphIndent`, `listLevels` i `markOrder`. Test ih veže za konstante domene, pa se ne mogu razići. Novi izvoz paketa je manja promjena paketa; ugovori ruta i `API_VERSION` se ne mijenjaju.
- Editor v5 zadanu vrijednost ne piše: lijevo poravnanje, uvlaka 0 i razina 0 šalju se kao `null` (odsutno). Tab i Shift+Tab mijenjaju razinu od 0 do 8.
- Dok rad nije v5 (odjeljak 10), klijent šalje dokument i korake verzije revizije nula rada, a polja i oznaku iz ovog ugovora ne šalje.

## Poznate granice

- Granice (uvlaka 5, devet razina) su vlasnikova odluka i izbor ugovora; nisu izmjerene na stvarnim radovima.
- Uvlaka je broj koraka, ne mjera: širinu koraka određuje prikaz i izvoz (PR 3).
- Zapis s poljem i bez njega daje dva hasha za isti prikaz (odjeljak 2.2), kao `level: 0` u v4.
- Uvoz DOCX-a i ODT-a ne čita poravnanje, uvlaku ni precrtano; uvoz i dalje gradi v4.

## Otvorena pitanja

- Oznake razina popisa 3 do 8 i zapis numeriranja u DOCX-u: PR 3 (vlasnik je odobrio `numbering.xml` i za izvoz v4, c.7859574659).

## Što bi ovaj ugovor moglo oboriti na reviewu?

- Dva zapisa istog prikaza (odsutno i zadano) i to da ih `contentEqual` ne izjednačuje.
- Zajednički validator v4 i v5: promjena pravila v4 mijenja i v5; svojstva iz odjeljka 12 drže da se v4 ne mijenja.
- Odbijanje v5 u izvozu i na ruti uživo do PR-a 2 i 3, umjesto tihog čitanja kao v4.
