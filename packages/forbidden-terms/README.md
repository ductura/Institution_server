# Rječnik zabranjenih izraza

Izrazi koje sučelje nikad ne koristi (Ductus [docs/PRODUCT.md](https://github.com/danielrisavi77-create/Ductus/blob/main/docs/PRODUCT.md) §5). Rječnik je paket `@ductura/forbidden-terms`, a ne dio `scripts/`, jer ga osim skenera `locales/` ([scripts/forbidden-terms](../../scripts/forbidden-terms/README.md)) čita i poslužitelj: zapis fakulteta smije takvu riječ imati samo u doslovnom navodu (D-341).

- `terms.ts`: `FORBIDDEN_TERMS` (hrvatske i engleske stavke), savijanje teksta (`foldText`, `foldPhrases`) i `findForbiddenTerms(text, lang?)`. Gdje se Ductus i doslovni §5 razlikuju, vrijedi stroža strana (ugovor Ductus#1836 c.6890523605, potvrda c.6890541239): „kopir-” samo u „Kopiraj navod”, „kopiranje navoda” i „Kopirano u međuspremnik”; „copy” samo u „Copy citation”; i prilog „vjerojatno”; retci s uvjetom provjeravaju se uvijek; „vanished data” i dodatni engleski popis D-276. U kodu je svaka razlika označena s „§5 delta N”.

Test `terms.test.ts` prenosi Ductusove slučajeve za `findForbiddenTerms` i dodaje pozitivne i negativne slučajeve za svaku razliku.
