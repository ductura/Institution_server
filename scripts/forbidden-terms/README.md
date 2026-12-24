# scripts/forbidden-terms

Rječnik zabranjenih izraza sučelja (Ductus [docs/PRODUCT.md](https://github.com/danielrisavi77-create/Ductus/blob/main/docs/PRODUCT.md) §5), prenesen iz Ductusa `scripts/forbidden-terms/terms.ts` na `d52a92c3` (S-1L.1, DAN-768, PR-b1).

- Rječnik `FORBIDDEN_TERMS`, savijanje teksta i `findForbiddenTerms` su u [packages/forbidden-terms](../../packages/forbidden-terms/README.md), jer ih čita i poslužitelj (FAK-10-SRV); `index.ts` ih odavde prosljeđuje.
- Nije preneseno: čitanje markupa (`findForbiddenTermsInMarkup` i prozori), `entities.ts` i Ductusov `scan.ts`. U `locales/` nema JSX-a ni HTML-a.
- `characters.ts` (PR-b2): `unreadableCharacters` (homoglifi, kontrole smjera teksta, znakovi koji razdvajaju riječ) i `shownText` (nalaz ili greška pišu takve znakove kao `\uXXXX`), preneseni doslovno iz istog izvora. Rječnik za njih izvozi `foldLetters` i `INVISIBLE`.
- `scan.ts` (PR-b2): `scanLocales(root)`, jedan validator cijelog `locales/`. Od DAN-774 `.ts` katalog čita iz sintaksnog stabla kao podatak, bez izvođenja. Opis je u [locales/README.md](../../locales/README.md), „Skener zabranjenih izraza”.
- `index.ts`: javno sučelje mape.

`characters.test.ts` prenosi Ductusove slučajeve za `unreadableCharacters` i `shownText`, a `scan.test.ts` skenira stvarni `locales/` i za svaku invarijantu ugovora ima negativni test na kopiji u privremenoj mapi.
