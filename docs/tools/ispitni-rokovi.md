# Skupljač ispitnih rokova

Alat `tools/ispitni-rokovi` (ALAT-ROK-SKUPLJAC, odluka Daniela 4. 12. 2026.) skuplja ispitne rokove sastavnica Sveučilišta u Zagrebu da se ne unose ručno svake godine. Samostalan je: ne dira poslužitelj ni bazu i ništa ne šalje u staging ni produkciju (to traži Danielovo odobrenje).

## Pokretanje

```text
pnpm rokovi:skupi --out rokovi-izlaz --only erf,fpz
```

Naredba prihvaća i oblik s `--` iza imena skripte (`pnpm rokovi:skupi -- --out …`). Nepoznata opcija, suvišan argument ili nepoznat ključ u `--only` zaustavljaju alat. Izlaz u mapi `--out`: `<ključ>.json` po fakultetu (oblik `ductura-local-calendar-proposal/1`), `izvjestaj.json` i `state.json`. `state.json` čuva sha256 izvora i prošle prijedloge; sljedeće pokretanje s istim `--state` javlja koji su se izvori promijenili i koji su se rokovi dodali, uklonili ili promijenili.

## Izvori

`izvori.json` je popis sastavnica: naziv, URL stranice s rokovima i/ili PDF akademskog kalendara. URL je upisan samo kad je provjeren; prazan znači „izvor nije pronađen”, ne izmišlja se. Provjereni su i imaju pravila ERF i FPZ. Ostale sastavnice idu u izvještaj kao „ručno”, dok im se ne pronađe izvor i napišu pravila.

## Dohvat

Samo HTTPS, uz `robots.txt` (404 znači dopušteno; 5xx, nedostupno ili nečitljivo znači zabranjeno: redak bez oblika `polje: vrijednost`, nepoznato polje ili pravilo prije `User-agent`), najviše jedan zahtjev u 5 s po domeni, `User-Agent: DucturaRokovi/1`, bez kolačića i preusmjeravanja. Putanja i pravilo uspoređuju se u istom obliku (RFC 9309 §2.2.2): postotno kodirani nerezervirani znakovi i UTF-8 tekst se dekodiraju, tekst se normalizira na NFC, a rezervirani znakovi (npr. `%2F`) ostaju kodirani; tako `%73tudiranje` odgovara pravilu `/studiranje/`, a `zaštićeno` u bilo kojem obliku pravilu `/zaštićeno/`. Polja i ime agenta ne razlikuju velika i mala slova, putanje razlikuju; vrijedi najdulje pravilo (Allow pri izjednačenju), `*` i završni `$`, prazan `Disallow` ništa ne zabranjuje, a skupine s našim imenom (`DucturaRokovi`, točno ime) ili `*` se spajaju. Promjena se otkriva po sha256 odgovora.

## Izvlačenje

Pravila po izvoru (`extract-erf.ts`, `extract-fpz.ts`) i zajedničko prepoznavanje hrvatskih datuma (`croatian-dates.ts`). PDF se čita iz tekstnog sloja (`unpdf`). Nema AI-ja ni vanjskih API ključeva. Kad pravila ne prepoznaju očekivano, izvor ide u izvještaj kao „ručno” i za njega se ne piše prijedlog.

Načelo je „zatvoreno pri sumnji” (fail closed): svaki neprepoznat, dvosmislen ili proturječan ulaz šalje fakultet na ručnu obradu, nikad tiho u „ok”. Primjeri: ograničenje roka ili naslova u zagradi koje pravila ne razumiju (ne odbacuje se), rok prije naslova s akademskom godinom, naslovi s različitim ili nevaljanim godinama (npr. `2026./2028.`), kalendar s više akademskih godina, rok naveden izvan mjesečnih odjeljaka kalendara, više najava prijave ispita. Za svako pravilo vrijedi isto i za tekst koji pravilo ne pročita. Zajedničko pravilo svih ekstraktora (`unread-rest.ts`, `findUnread`): kad pravilo prepozna unos, ostatak njegovih redaka, ispred i iza prepoznatog dijela, smije biti samo prazan ili interpunkcija. Sve ostalo (npr. „(samo za diplomske studije)” iza razdoblja ili pisanih termina) šalje fakultet na ručnu obradu; prepoznat unos s neprepoznatim ostatkom nikad nije „ok”. U FPZ kalendaru redak odmah ispod prepoznatog unosa mora započeti novu stavku (dan, mjesečni naslov ili legenda), inače je nastavak unosa koji pravilo nije pročitalo. Neprepoznat redak s riječju ograničenja („samo”, „isključivo”, „vrijedi”, „važi”, „osim”, „izuzev”, „odnosi se na”) ide na ručnu obradu u svim izvorima. Uz to, po izvoru:

- ERF se čita redak po redak. Redak je naslov roka, redak roka, cijela rečenica pravila prijave ili neutralan tekst. Naslov u drugom obliku ne ostavlja opseg prethodnog naslova na snazi: rokovi ispod njega idu na ručnu obradu. Vrsta roka (predrok, rok) mora odgovarati naslovu. Neprepoznat redak s riječju roka, akademskom godinom, brojčanim datumom, satom prijave šalje fakultet na ručnu obradu. Isto vrijedi za neprepoznat redak s ograničenjem (semestar, studij, godina, „samo”, „vrijedi”, „važi”, „osim”, „odnosi se na”), npr. zasebna napomena „rokovi vrijede samo za kolegije ljetnog semestra”: ne smije se izgubiti, pa rok ne dobiva širi opseg od objavljenog. Pravilo prijave čita se kao cijela rečenica, pa svaka promjena teksta ide osobi.
- FPZ PDF: nakon razdoblja, izvanrednih rokova i ponovljenog retka drugog termina, ostatak mjesečnog odjeljka i uvoda ne smije sadržavati riječi o ispitima (ispit, termin, rok, pisani); dopuštena je samo legenda na kraju, bez datuma. Dvotočka iza razdoblja bez pročitanih pisanih termina, naslov odjeljka koji nije mjesec, datum koji ne počinje u mjesecu svog odjeljka i redak drugog termina koji se ne slaže s pročitanim terminom idu na ručnu obradu.
- FPZ stranica: najava pisanih termina i najava prijave čitaju se cijele; ostatak stranice ne smije sadržavati riječi pisani, termin, prijava, odjava, rok ili predrok. Naziv datoteke izvanrednog roka samo veže stranicu kao dodatni izvor; naziv s datumom kojeg nema u kalendaru ide na ručnu obradu.

Pokvarena datoteka stanja prošlog pokretanja zaustavlja alat umjesto da se tiho smatra prvim pokretanjem.

## Provjere

Datum izvan akademske godine, kraj prije početka, podtermin izvan roditelja, podtermin bez roditelja, ponovljen id i nevaljan datum. Svaki nalaz provjere šalje fakultet na ručnu obradu, i kad je rok izostavljen (npr. isti id s različitim datumima). Akademska godina koja ne daje valjan raspon također ide na ručnu obradu. Jedina izostavljena stavka koja ne traži osobu je prethodni jesenski rok na početku FPZ kalendara, prije početka nastave; svako drugo razdoblje izvan godine je problem.

## Testovi

`tools/ispitni-rokovi/*.test.ts`, bez mreže, sa snimkama u `fixtures/`. Izlaz za ERF i FPZ mora biti jednak kalendaru iz Ductus#2063 (komentar 7396684518).

## Otvoreno

- GitHub Action po rasporedu (tjedno od svibnja do listopada, inače mjesečno) ide zasebnim PR-om jer nova datoteka u `.github/` čini PR kritičnim.
- Ostale sastavnice UNIZG-a nemaju provjeren URL ni pravila.
