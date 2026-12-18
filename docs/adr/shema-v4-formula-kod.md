# ADR: formula u shemi v4 i četiri nova jezika bloka koda

SHEMA-V4-FORMULA-KOD `srv/shema-v4-formula-kod`, ugovor [`docs/contracts/document-schema-v4.md`](../contracts/document-schema-v4.md) (odjeljci 4.1, 4.2 i 12).

**Status: PRIJEDLOG.** Izveden po zadatku SHEMA-V4-FORMULA-KOD (kritično: ugovor dokumenta); čeka vlasnikovu potvrdu.

## 1. Kontekst

Zadatak SHEMA-V4-FORMULA-KOD traži da shema v4 ima blok-formulu i formulu u retku te blok koda i za C++, MATLAB, Verilog i VHDL, u istom obliku kao editor (WEB, `packages/editor-core`). Shema dokumenta v4 je ugovor između editora i poslužitelja; vlasnik ugovora je SRV.

Stanje prije ove promjene (`main` @ `f18fabf`):

- `formula` (atom bloka, `{type, id, tex}`) i `inlineFormula` (inline atom, `{type, tex}`) već su u shemi v4 od SRV-10A: tipovi u `server/domain/document/schema.ts`, provjera u `validate-v4.ts` (`FORMULA_TEX_INVALID`, `INLINE_FORMULA_NOT_ALLOWED`), pravila u ugovoru, odjeljak 4.1, i klasa 52. Granice su 4000 kodnih točaka za blok i 1000 za formulu u retku.
- `CODE_LANGUAGES` je imao sedam jezika: `c`, `html`, `java`, `javascript`, `python`, `r`, `sql`.

## 2. Odluka

1. **Formula ostaje kakva jest.** Oblik je `{tex: string}` uz `id` za blok; `tex` je uredan tekst (bez razmaka na rubu i prijeloma retka, nije prazan) do 4000 (blok) ili 1000 (u retku) kodnih točaka. Granica broji kodne točke, ne UTF-16 jedinice. Ova promjena dodaje samo zlatne vektore koji to zaključavaju (klasa 67).
2. **`CODE_LANGUAGES` dobiva `cpp`, `matlab`, `verilog` i `vhdl`.** Popis ostaje zatvoren i abecedni: `c`, `cpp`, `html`, `java`, `javascript`, `matlab`, `python`, `r`, `sql`, `verilog`, `vhdl`. Vrijednost se piše točno tako; drugi zapis (`C++`, `CPP`, `systemverilog`) je `CODE_LANGUAGE_INVALID`.
3. **Zlatni vektori** u `server/domain/document/golden-vectors-v4.json`: prihvaćen dokument s formulom točno na obje granice (zadnji znak izvan BMP-a) i blokovima koda u četiri nova jezika, te odbijeni dokumenti za jednu kodnu točku preko granice, `tex` kao broj i `null` te jezik `C++`. Bajtovi i SHA-256 izvedeni su izvan koda koji se provjerava (Python), kao i dosadašnji vektori.

## 3. Zašto je promjena aditivna

- Nijedan postojeći dokument ne sadrži nove vrijednosti, pa svaki dokument valjan prije promjene ostaje valjan s istim bajtovima i hashem. Migracije nema; `schemaVersion` ostaje 4.
- Promijenjen je samo skup dopuštenih vrijednosti jednog neobaveznog polja; nijedno polje nije dodano, uklonjeno ni postalo obavezno.
- U OpenAPI-ju je `language` bloka koda običan `string`, pa se sheme ruta ne mijenjaju i `contracts:breaking` nema što usporediti.

## 4. Posljedice

- **WEB** mora preslikati isti popis u `packages/editor-core` (`schema.ts`; provjeru koriste `validate-v4.ts`, `edit-step.ts` i `extensions-v4.ts`).
- **Redoslijed uvođenja:** editor smije ponuditi nove jezike tek kad svaki WEB klijent nosi novi popis. Validator v4 u starom klijentu (i u starom bundleu otvorenom u pregledniku) nepoznat jezik odbija s `CODE_LANGUAGE_INVALID`, pa bi takav klijent mogao odbiti cijeli dokument, a ne samo prikazati kod bez bojenja. To je otvoren rizik dok WEB promjena nije posvuda.
- Izvoz (DOCX) ne ovisi o jeziku bloka koda; ništa se ne mijenja.

## 5. Poznate granice

- Granice 4000 i 1000 su izbor ugovora i prototipa, nisu izmjerene na stvarnim radovima (ugovor, „Poznate granice”).
- Validator ne provjerava je li `tex` ispravan LaTeX ni pripada li kod navedenom jeziku.
