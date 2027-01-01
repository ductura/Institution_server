# ADR: manifest uvoza v2 (tragovi uz PDF i ODT)

F4-PM2-R18 (M8.10), `Risk: critical`.

**Status: PRIHVAĆENO** (vlasnik, 27. 11. 2026.; dopuna §5 o izostavljenom i uvozu DOCX-a u dokument v4 prihvaćena 30. 11. 2026., Ductus#2063, odgovor na BLOK c.7294028633: „Da, odobravam”). Ductusova strana ugovora odsječka v4 (golden vektori bajt po bajt isti u oba repoa) zaseban je zadatak u Ductus repou, a ovaj repo je ne dira. `ductus-import-manifest-v1` i [`import-contract.md`](import-contract.md) vrijede bez promjene.

## Kontekst

- M8.10 traži da uvoz PDF-a i ODT-a izvuče tragove, kao što ih DOCX već daje.
- U manifestu v1 trag je samo brojač po vrsti, `{traceKind, count}`. Vrste su `comment`, `deletion` i `insertion`. Bez autora, datuma i povijesti pisanja (D-198 t. 5; [`import-contract.md`](import-contract.md) §2, M1, M15, K8). Tekst i mjesto komentara iz DOCX-a od 31. 12. 2026. dobiva samo student u odgovoru uvoza (ED-POB-36-SRV); u manifestu ih nema.
- Manifest v1 zabranjuje `traces` uz `pdf`, pa ni prazan niz nije dopušten (M9). `fileFormat` je samo `docx` ili `pdf`. Tablica `collaboration.import_event` ima `CHECK (file_format IN ('docx','pdf'))`.
- Oblik manifesta zadaje Ductusov ugovor odsječka v4, a golden vektori su bajt po bajt isti u oba repoa. Tragovi uz PDF u v1 bili bi prijelomna promjena: stari čitači odbili bi takav manifest s `MANIFEST_INVALID`.

Odluka vlasnika od 27. 11. 2026. je preporuka A: novi ugovor manifesta, pa migracija, pa čitač ODT-a, pa tragovi u PDF-u. Svaki korak je zaseban zadatak.

## Odluka

### 1. Nova shema `ductus-import-manifest-v2`

Pisac ostaje isti: manifest i dalje stvara samo poslužitelj. Čitač prihvaća i v1 i v2, a `manifestSchema` određuje pravila. Nijedan v1 manifest se ne mijenja ni ne prepisuje. Njegov `manifestSha256` ostaje isti.

Razlike prema v1:

| Polje                  | v1                            | v2                                                                 |
| ---------------------- | ----------------------------- | ------------------------------------------------------------------ |
| `manifestSchema`       | `ductus-import-manifest-v1`   | `ductus-import-manifest-v2`                                        |
| `fileFormat`           | `docx`, `pdf`                 | `docx`, `pdf`, `odt`                                               |
| `traces` uz `docx`     | obvezan, može biti `[]`       | isto                                                               |
| `traces` uz `pdf`      | zabranjen                     | obvezan, može biti `[]`                                            |
| `traces` uz `odt`      | —                             | obvezan, može biti `[]`                                            |
| `importKind` uz `odt`  | —                             | samo `file-upload`                                                 |
| `savedAt`              | samo `cloud-version` + `docx` | isto                                                               |
| `contentSchemaVersion` | —                             | `4` ili `5` uz `docx`, `2` uz `pdf`, `2` ili `5` uz `odt` (§5)     |
| `omitted`              | —                             | uz `docx` i `odt` v5 obvezan, može biti `[]`; inače zabranjen (§5) |

Element traga je isti kao u v1: `{traceKind, count}`, `count ≥ 1`, najviše tri elementa, svaka vrsta jednom, kanonskim redom. Kanonski oblik, red ključeva i tri hasha računaju se kao u v1.

### 2. Što se broji

| Format | `comment`                                                                                     | `deletion`                              | `insertion`                              |
| ------ | --------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------- |
| DOCX   | bez promjene (v1)                                                                             | bez promjene                            | bez promjene                             |
| ODT    | `office:annotation` u `content.xml` (bez `office:annotation-end`)                             | `text:changed-region` s `text:deletion` | `text:changed-region` s `text:insertion` |
| PDF    | anotacije `/Annot` podtipa `Text` i `FreeText` (`Popup` se ne broji jer pripada roditeljskoj) | nikad                                   | nikad                                    |

U ODT-u se `text:changed-region` s `text:format-change` (promjena oblikovanja) ne broji jer nije ni brisanje ni umetanje.

PDF nema praćene promjene, pa `deletion` i `insertion` u PDF-u ne postoje. Čitač ih ne pogađa iz izgleda stranice.

Odgovori na komentare u PDF-u (anotacija s ključem `/IRT`) ne broje se zasebno: jedna nit je jedan `comment`, jer se broji samo anotacija bez `/IRT`. `FreeText` se broji kao `comment` neovisno o tome kako izgleda na stranici. Tekst anotacije nikad ne ulazi u tekst dokumenta (vidi „Tekst i `contentSha256`” niže). Pravilo za odgovore je pod „Otvoreno za review”, t. 4.

### 2a. Tekst i `contentSha256`

- **PDF**: tekst i `contentSha256` računaju se kao u v1. Anotacije ne ulaze u tekst, pa isti PDF ima isti `contentSha256` u v1 i v2.
- **ODT**: tekst je tijelo `office:text` iz `content.xml`. U tekst ne ulaze sadržaj `office:annotation`, `text:tracked-changes` (dakle ni obrisani tekst) ni zaglavlja i podnožja. Umetnuti tekst ulazi kao dio dokumenta. `contentSha256` se računa nad tim tekstom istom normalizacijom kao za DOCX.
- Točnu normalizaciju (razmaci, prijelomi odlomaka, Unicode) za oba formata ugovaraju Ductus i SRV u koraku 1, zajedno s golden vektorima. Bez njih ugovor odsječka v4 nije potpun i korak 1 se ne spaja.

Ne čita se ništa od ovoga: autor (`dc:creator`, `/T`), datum (`dc:date`, `/M`, `/CreationDate`), sadržaj komentara (`/Contents`, tekst unutar `office:annotation`) ni naziv datoteke. Pravila M1, M15 i K8 vrijede i za nove formate. Iznimka (PROC-META-SRV, 10. 12. 2026.): za verziju etape poslužitelj, samo uz uključen prekidač ustanove, čita u zaseban zapis vrijeme stvaranja i zadnje izmjene i ostale tehničke činjenice iz [`import-file-facts-v1.md`](../contracts/import-file-facts-v1.md); manifest i njegovi hashevi ostaju bez njih, a autor se ne čita nikad. Druga iznimka (ED-POB-36-SRV, odluka vlasnika 31. 12. 2026.): iz DOCX-a se čitaju tekst i mjesto komentara, samo za odgovor studentu koji je poslao datoteku ([`import-preview-v4.md`](../contracts/import-preview-v4.md), „Komentari iz Worda”). Ne spremaju se, a manifest i hashevi ostaju isti. Za PDF i ODT sadržaj komentara se i dalje ne čita.

### 3. B3 i kodovi odbijanja

Poslužitelj tragove računa sam iz primljenih bajtova. Razlika prema klijentovom manifestu daje `TRACES_MISMATCH`, kao u v1. Novih kodova nema.

### 4. Redoslijed (svaki je zaseban zadatak i PR)

1. **Ugovor**: Ductus i SRV objavljuju shemu v2 u ugovoru odsječka v4, zajedno s golden vektorima za `odt` i za `pdf` s tragovima. U SRV-u: `server/contracts/import/manifest.ts` dobiva `ImportManifestV2`, a čitač vraća uniju v1 i v2. Testovi M7–M9 dobivaju v2 parove: v1 i dalje odbija `traces` uz `pdf`, a v2 ga traži.
2. **Migracija** (val 2; počinje tek uz vlasnikovo ODOBRENO za val 2, prema planu valova F4, `ductura/.github` PR #126, `docs/plan/valovi-f4-srv.md`): `CHECK (file_format IN ('docx','pdf','odt'))` na `collaboration.import_event`, uz retke u pgTAP matrici. Postojeća migracija se ne mijenja; nova zamjenjuje ograničenje.
3. **Čitač ODT-a** (`server/import/odt/`): ZIP i `content.xml`, uz iste granice čitanja kao DOCX (B-8, broj unosa, raspakirana veličina i dubina XML-a). Daje tekst i tragove. Šifrirani ODT (`manifest:encryption-data` u `META-INF/manifest.xml`) i aktivni sadržaj (makroi `Basic/`, `office:scripts`, `office:event-listeners`, ugrađeni objekti `Object */`) nisu u opsegu ovog ADR-a. Kako ih čitač odbija, odlučuje se prije koraka 3 (vidi „Otvoreno za review”, t. 5), i to bez novih kodova u manifestu.
4. **Tragovi u PDF čitaču** (`server/import/pdf/`): broji `/Annot` podtipa `Text` i `FreeText`, uz granicu broja anotacija po stranici i ukupno.

Koraci 2–4 ne počinju prije koraka 1.

## 5. Izostavljeno i DOCX kao dokument v4 (dopuna 30. 11. 2026.)

Zadatak UVOZ-DOCX-FUSNOTE-SRV. Vlasnik je odobrio: (a) novu aditivnu rutu uvoza koja vraća dokument v4 s fusnotama i tablicama, a `work.imports.post` (v2), njezin odgovor, ADR [`import-contract.md`](import-contract.md), odsječak v4 i golden vektori v1 ostaju nepromijenjeni (bez `contracts:breaking`); (b) manifest v2 s tragom izostavljenog (vrsta i broj). `ImportTraceV1` i manifest v1 ostaju kakvi jesu.

### 5.1 Manifest

- `contentSchemaVersion` imenuje verziju dokumenta čiji JCS hashira `contentSha256`: `4` ili `5` za DOCX, `2` za PDF, `2` ili `5` za ODT. `5` daju samo pregledi s popisima `work.imports.preview-lists.post` (ED-POB-120-SRV) i `work.imports.review.post` (UVOZ-PREGLED-BEZ-SLIKA-SRV) te njihovi nasljednici; ODT kao `5` čita samo `work.imports.review-odt.post` (ED-POB-114-SRV, 116, 117). Od tih uvoza sprema se samo `work.imports.file.post` (§5.3), a dodavanje u rad (`append-v4.ts`) i dalje prima samo `4`. Isti DOCX u v1 i v2 ima različit `contentSha256`, jer je sadržaj drugi dokument.
- `omitted` je popis `{omittedKind, count}`, `count ≥ 1`, svaka vrsta najviše jednom, kanonskim redom (redoslijed kodnih jedinica, kao JCS): `comment`, `endnote`, `equation`, `field`, `footnote`, `headerFooter`, `image`, `table`, `textBox`. Samo vrsta i broj: nikad tekst, autor, datum ni naziv datoteke (M1, M15, K8, D-292).
- Uz `pdf` i `odt` sa sadržajem v2 ključa `omitted` nema, jer ti čitači ništa ne broje; uz `odt` sa sadržajem v5 obvezan je kao uz `docx`. Prazan popis značio bi „ništa nije izostavljeno”, a to nitko nije provjerio.
- B3: poslužitelj popis računa sam; razlika daje novi kod `OMITTED_MISMATCH` (popis `IMPORT_MANIFEST_V2_REJECT_CODES`). Kodovi v1 se ne mijenjaju.
- Golden vektori SRV strane su u `server/contracts/import/golden-vectors/import-manifest-v2.json` (računati Pythonom, izvan koda pod testom). Ductusova strana je zaseban zadatak.

### 5.2 Što se broji kao izostavljeno (DOCX)

| Vrsta          | Što                                                                                                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `comment`      | komentar iz dijela komentara (isti broj kao trag `comment`)                                                                                                                                        |
| `endnote`      | referenca na endnotu; endnote se ne prenose                                                                                                                                                        |
| `equation`     | jednadžba (`m:oMath`, `m:oMathPara`) koja nije postala čvor formule: prazna, veća od granice pretvorbe ili u naslovu, ćeliji tablice, fusnoti ili predugačka za čvor (tada ostaje LaTeX kao tekst) |
| `field`        | polje (`w:fldSimple`, složeno polje); kod polja se izostavlja, spremljeni rezultat ostaje kao tekst                                                                                                |
| `footnote`     | fusnota koja ne stane u dokument v4: u naslovu ili ćeliji tablice, prazna, dulja od 2000 točaka ili bez teksta u dijelu fusnota                                                                    |
| `headerFooter` | dio zaglavlja ili podnožja koji glavni dokument imenuje; ne čita se                                                                                                                                |
| `image`        | crtež, slika, objekt ili zamjenski sadržaj bez okvira teksta                                                                                                                                       |
| `table`        | tablica pročitana kao odlomci jer je v4 ne može prikazati (npr. ćelija dulja od 1000 točaka), ili ugniježđena tablica spljoštena u ćeliju                                                          |
| `textBox`      | okvir teksta (`w:txbxContent`, `wps:txbx`, `v:textbox`)                                                                                                                                            |

### 5.3 Čitač i ruta

- Čitač (`server/import/docx/convert-v4.ts`) prolazi dokument istim pravilima kao v2: isti tekst, isti tragovi (tragovi u fusnotama se ne broje, kao u v1), ništa se ne pokreće ni ne dohvaća. Fusnota postaje atom `footnote` s čistim tekstom (odlomci spojeni razmakom). Tablica postaje tablica v4 (ćelije kao čisti tekst, `gridSpan` i `vMerge` kao spajanja, ponovljeni prvi redak kao zaglavlje). Svaki tekst nosi oznaku `imported` (dokument v4 §3.1). Popisi ostaju `bulletItem` kao u v2.
- Dio fusnota čita se samo za v4. Neispravan dio fusnota odbija v4 uvoz, a v2 ga i dalje ne otvara.
- Ruta je `POST /api/v1/works/{documentId}/imports/preview` (`work.imports.preview.post`): isti ulaz i ista vrata (`collaboration.import_gate`) kao `work.imports.post`, samo DOCX, odgovor 200. Ništa se ne sprema: pregled v4 se ne može potvrditi, jer baza (`collaboration.is_import_manifest`) ne prima manifest sa sadržajem v4.
- Pohrana i potvrda manifesta v2 (ED-POB-62-SRV, migracija `20270102140000_import_manifest_v2_docx.sql`): `is_import_manifest` uz v1 prima i v2, ali samo za preneseni DOCX sa sadržajem v5. Sprema ga `work.imports.file.post`, a potvrđuje postojeća `work.imports.confirm.post`. ODT i PDF s v2 baza i dalje odbija. Spremljeni manifest čita samo baza, pa nijedan stari čitač ne dobiva v2.

## Posljedice

- `manifestSha256` za iste bajtove razlikuje se između v1 i v2 jer je shema drugačija. Pri uvozu poslužitelj zapisuje samo v2, a stari zapisi ostaju v1.
- WEB prikazuje tragove za PDF i ODT jednako kao za DOCX.
- Ductusov čitač mora prihvaćati v2 prije nego što SRV počne zapisivati v2. To je uvjet za korak 3 i 4.

## Otvoreno za review

1. Treba li v2 uz `pdf` dopustiti i `cloud-version`? Prijedlog: ne, jer za PDF nema verzija u oblaku.
2. Treba li uz PDF brojati i označavanja (`Highlight`, `StrikeOut`, `Underline`)? Prijedlog: ne, jer nisu komentar ni praćena promjena. Ostaje za kasniju verziju.
3. Treba li za ODT podržati i `.fodt` (ravni XML)? Prijedlog: ne, jer sučelje nudi samo `.odt`.
4. Broje li se odgovori na PDF komentare (`/IRT`) zasebno? Prijedlog: ne, kao u §2, jer se tako ne može naslutiti tko je s kim razgovarao.
5. Kako se odbija šifrirani ODT i ODT s aktivnim sadržajem? Prijedlog: odbiti, kao kod PDF-a (`PDF_ENCRYPTED`, `PDF_ACTIVE_CONTENT` u [`import-contract.md`](import-contract.md) D2 i D3). Hoće li se dodati opći kodovi za čitače ili posebni kodovi za ODT, odlučuje se prije koraka 3. Na manifest to ne utječe.
