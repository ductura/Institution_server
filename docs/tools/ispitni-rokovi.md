# Skupljač ispitnih rokova

Alat `tools/ispitni-rokovi` (ALAT-ROK-SKUPLJAC, odluka Daniela 4. 12. 2026.) skuplja ispitne rokove sastavnica Sveučilišta u Zagrebu da se ne unose ručno svake godine. Samostalan je: ne dira poslužitelj ni bazu i ništa ne šalje u staging ni produkciju (to traži Danielovo odobrenje).

## Pokretanje

```text
pnpm rokovi:skupi -- --out rokovi-izlaz --only erf,fpz
```

Izlaz u mapi `--out`: `<ključ>.json` po fakultetu (oblik `ductura-local-calendar-proposal/1`), `izvjestaj.json` i `state.json`. `state.json` čuva sha256 izvora i prošle prijedloge; sljedeće pokretanje s istim `--state` javlja koji su se izvori promijenili i koji su se rokovi dodali, uklonili ili promijenili.

## Izvori

`izvori.json` je popis sastavnica: naziv, URL stranice s rokovima i/ili PDF akademskog kalendara. URL je upisan samo kad je provjeren; prazan znači „izvor nije pronađen”, ne izmišlja se. Provjereni su i imaju pravila ERF i FPZ. Ostale sastavnice idu u izvještaj kao „ručno”, dok im se ne pronađe izvor i napišu pravila.

## Dohvat

Samo HTTPS, uz `robots.txt` (404 znači dopušteno, 5xx ili nedostupno znači zabranjeno), najviše jedan zahtjev u 5 s po domeni, `User-Agent: DucturaRokovi/1`, bez kolačića i preusmjeravanja. Promjena se otkriva po sha256 odgovora.

## Izvlačenje

Pravila po izvoru (`extract-erf.ts`, `extract-fpz.ts`) i zajedničko prepoznavanje hrvatskih datuma (`croatian-dates.ts`). PDF se čita iz tekstnog sloja (`unpdf`). Nema AI-ja ni vanjskih API ključeva. Kad pravila ne prepoznaju očekivano, izvor ide u izvještaj kao „ručno” i za njega se ne piše prijedlog.

## Provjere

Datum izvan akademske godine (cijeli rok izvan godine se izostavlja i prijavljuje, djelomično se zadržava i prijavljuje), kraj prije početka, podtermin izvan roditelja, podtermin bez roditelja, ponovljen id i nevaljan datum.

## Testovi

`tools/ispitni-rokovi/*.test.ts`, bez mreže, sa snimkama u `fixtures/`. Izlaz za ERF i FPZ mora biti jednak kalendaru iz Ductus#2063 (komentar 7396684518).

## Otvoreno

- GitHub Action po rasporedu (tjedno od svibnja do listopada, inače mjesečno) ide zasebnim PR-om jer nova datoteka u `.github/` čini PR kritičnim.
- Ostale sastavnice UNIZG-a nemaju provjeren URL ni pravila.
