# server/import/odt

Čitač ODT-a za uvoz (F4-PM2-R18, korak 3), po ADR-u [manifest uvoza v2](../../../docs/adr/import-manifest-v2.md) §2, §2a i §4 t. 3.

- `signature.ts`: ODT se prepoznaje po sadržaju: prvi unos ZIP-a je `mimetype`, spremljen bez sažimanja i bez dodatnog polja, s točno `application/vnd.oasis.opendocument.text`.
- `read-odt.ts`: cijelo čitanje stalnim redom. ZIP i XML čitaju čitači DOCX-a (`../docx/zip.ts`, `../docx/xml.ts`), pa vrijede iste granice (B-8, broj unosa, raspakirana veličina i omjer, dubina i atributi XML-a), iste putanje (bez `..`, bez apsolutne) i isto odbijanje DTD-a i entiteta. Čita se samo `META-INF/manifest.xml` i `content.xml`; `meta.xml`, `styles.xml` i `settings.xml` nikad.
- `convert.ts`: `office:text` u dokument v2 (odlomak, naslov 1 do 3, stavka popisa, citat, podebljano, kurziv, ćelije tablice kao odlomci) i tragovi: `office:annotation`, `text:changed-region` s `text:deletion` ili `text:insertion`.

Šifrirani ODT i aktivni sadržaj odbijaju se postojećim kodovima ugovora: `ZIP_ENCRYPTED`, `MACRO_PRESENT` (`Basic/`, `Scripts/`, `office:scripts` sa sadržajem, `script:*`, `office:event-listeners`) i `EMBEDDED_CONTENT` (`Object N/`, `draw:object`, `draw:object-ole`, `draw:plugin`, `draw:applet`).

**Dokument v5 (ED-POB-101-SRV, 114, 116, 117, 121):** `readOdtV5` vraća isti dokument kao čitač DOCX-a s popisima: boju i podlogu teksta, velika i mala slova, razmak slova, razmake i uvlake odlomka, nazvane stilove, tabulatore, prijelome retka, vodoravnu crtu, popise, tablice i fusnote. `to-docx-tree.ts` u memoriji prevodi `content.xml` i `styles.xml` u stablo Worda (`docx-look.ts` izgled i stilovi, `docx-lists.ts` popisi), a `../docx/convert-v4.ts` ga pretvara po istim granicama. Komentari se samo broje. Slike, okviri, endnote, zaglavlja i podnožja broje se kao izostavljeni.

`prepareOdtImportV5` radi manifest v2 sa sadržajem v5. Čitaju ga samo rute `work.imports.review-file.post` i `work.imports.preview-file.post`; ranije rute ODT i dalje odbijaju.

Testovi grade izmišljene pakete u memoriji; u repou nema binarnih datoteka.
