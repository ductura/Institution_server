# tools/ispitni-rokovi

Samostalan alat koji skuplja ispitne rokove sastavnica Sveučilišta u Zagrebu iz javnih stranica i PDF-ova akademskih kalendara, da se rokovi ne unose ručno svake godine. Ne dira kod poslužitelja ni bazu. Cjelovit opis je u [docs/tools/ispitni-rokovi.md](../../docs/tools/ispitni-rokovi.md).

## Što radi

Za svaki izvor iz `izvori.json` dohvaća stranicu i/ili PDF, pravilima izvlači rokove (bez AI-ja i vanjskih ključeva), provjerava ih i piše JSON `ductura-local-calendar-proposal/1` po fakultetu te izvještaj o razlikama prema prošlom pokretanju. Izvor bez URL-a ili s pravilima koja ne uspiju ide u izvještaj kao „ručno”.

## Tko ga zove

Ručno: `pnpm rokovi:skupi [--out mapa] [--only erf,fpz] [--state datoteka]`. Raspored u GitHub Actionu dolazi zasebnim PR-om.

## Koje podatke dira

Samo javne stranice (HTTPS, `robots.txt`, najviše jedan zahtjev u 5 s po domeni, `User-Agent: DucturaRokovi/1`, bez kolačića i osobnih podataka). Piše samo u izlaznu mapu (`<fakultet>.json`, `izvjestaj.json`, `state.json` s hashevima i prošlim prijedlozima).

## Što izvozi

`index.ts`: `runCollector`, `extractErf`, `extractFpz`, `checkTerms`, `academicWindow`, `buildProposal`, `diffProposals`, `createFetcher`, `loadSources` i tipovi.

## Što ne smije uvoziti

Ništa iz `server/`. Alat ne smije slati ništa u staging ni produkciju.
