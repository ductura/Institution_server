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

Samo HTTPS, uz `robots.txt` (404 znači dopušteno; 5xx, nedostupno ili nečitljivo znači zabranjeno: redak bez oblika `polje: vrijednost`, nepoznato polje, pravilo prije `User-agent` ili putanja pravila koja ne počinje s `/` ili `*`; `Sitemap` i `Crawl-delay` između redaka `User-agent` ne prekidaju skupinu), najviše jedan zahtjev u 5 s po domeni (zadnje dvije oznake imena poslužitelja, pa `www.erf.unizg.hr` i `www.fpz.unizg.hr` dijele razmak), `User-Agent: DucturaRokovi/1`, bez kolačića i preusmjeravanja. Putanja i pravilo uspoređuju se u istom obliku (RFC 9309 §2.2.2): postotno kodirani nerezervirani znakovi i UTF-8 tekst se dekodiraju, tekst se normalizira na NFC, a rezervirani znakovi (npr. `%2F`) ostaju kodirani; ASCII koji URL nikad ne nosi sirov (razmak, navodnici, zagrade `<>{}`) uspoređuje se kao postotni kod, a prazan upit (`/a?`) se čuva; tako `%73tudiranje` odgovara pravilu `/studiranje/`, a `zaštićeno` u bilo kojem obliku pravilu `/zaštićeno/`. Polja i ime agenta ne razlikuju velika i mala slova, putanje razlikuju; vrijedi najdulje pravilo (Allow pri izjednačenju), `*` i završni `$`, prazan `Disallow` ništa ne zabranjuje, a skupine s našim imenom (`DucturaRokovi`, točno ime) ili `*` se spajaju. Promjena se otkriva po sha256 odgovora.

## Izvlačenje

Pravila po izvoru (`extract-erf.ts`, `extract-fpz.ts`) i zajedničko prepoznavanje hrvatskih datuma (`croatian-dates.ts`). PDF se čita iz tekstnog sloja (`unpdf`). Nema AI-ja ni vanjskih API ključeva. Kad pravila ne prepoznaju očekivano, izvor ide u izvještaj kao „ručno” i za njega se ne piše prijedlog.

Načelo je „zatvoreno pri sumnji” (fail closed): svaki neprepoznat, dvosmislen ili proturječan ulaz šalje fakultet na ručnu obradu, nikad tiho u „ok”. Primjeri: ograničenje roka ili naslova u zagradi koje pravila ne razumiju (ne odbacuje se), rok prije naslova s akademskom godinom, naslovi s različitim ili nevaljanim godinama (npr. `2026./2028.`), kalendar s više akademskih godina, rok naveden izvan mjesečnih odjeljaka kalendara, više najava prijave ispita.

**Bijela lista, ne rječnik.** Izvor se prihvaća samo kad je svaki njegov redak pročitan u cijelosti: pravilom koje izvlači unos ili pravilom za poznat tekst bez podataka o rokovima (naslovi, praznici, tablica datoteka, poznati odlomci, doslovno kako stoje u izvoru). Svaki drugi redak ili odlomak, gdje god bio i što god pisao, šalje fakultet na ručnu obradu; ništa se ne procjenjuje po ključnim riječima. Tako zasebna napomena kao „Isključivo za redovite studente.” ispod prepoznatog roka nikad ne nestaje. Zajednički kod je `unread-rest.ts` (`findUnread`): unos može prelaziti preko više redaka (PDF lomi duge retke), a uz pročitani unos na retku smiju ostati samo razmaci i `. , ; :`. Promijenjena riječ u poznatom odlomku također je nepoznat tekst. Svako razdoblje koje izvor navodi svake godine mora postojati (ERF: dva predroka i tri roka; FPZ: zimski, ljetni i jesenski rok akademske godine); razdoblje koje nedostaje nije godina bez njega, nego izvor u drugom obliku.

**Sadržajni element stranice.** S HTML stranice čita se samo element sa sadržajem odjeljka (ERF: `div.text`, FPZ: `div.cnt-content`) čiji je prvi redak naslov „Ispitni rokovi”; zaglavlje, izbornici i podnožje stranice nisu dio odjeljka. Ako takvog elementa nema ili stranica ima još jedan element iste klase, izvor ide na ručnu obradu. Tekst izvan tog elementa (izbornik, podnožje, modul s datotekama prošlih godina na stranici ERF-a) svjesno se ne čita; to je granica pravila, a ne propust. Uklanjaju se samo prave HTML oznake: `<` iza kojeg nije slovo, `/`, `!` ili `?` tekst je koji preglednik prikazuje. Snimka ERF-a sadrži cijeli taj element (dohvaćeno 4. 12. 2026.); živa stranica ERF-a i FPZ-a od tog dana daje isti kalendar bez ijednog problema.

**Svaki datum i vrijeme.** Svaki datum i vrijeme iz izvora prolazi istu provjeru (`croatian-dates.ts`: `isoDate`, `isoTime`, `impossibleDatesAndTimes`): dan mora postojati u mjesecu (veljača i prijestupna godina, 30/31), sat 0–23, minuta 0–59. To vrijedi za rokove, pisane termine, početak prijava (npr. „31. veljače 2027.” ili „u 25.99 sati” idu na ručnu obradu), vrijeme izvanrednog roka (kraj mora biti iza početka), početni dan raspona (u mjesecu i godini kraja, npr. `32. – 29. 1. 2027.`), dane praznika u mjesecu svog odjeljka, mrežu dana mjeseca (1 do zadnjeg dana, bez praznine), datume objave i osmeroznamenkaste datume u nazivima datoteka. Završna provjera prijedloga to ponavlja za svaki rok (`INVALID_DATE`).

Uz to, po izvoru:

- ERF se čita redak po redak. Redak je naslov roka, redak roka, cijela rečenica pravila prijave ili poznat odlomak. Naslov u drugom obliku ne ostavlja opseg prethodnog naslova na snazi: rokovi ispod njega idu na ručnu obradu. Vrsta roka (predrok, rok) mora odgovarati naslovu. Pravilo prijave čita se kao cijela rečenica, pa svaka promjena teksta ide osobi.
- FPZ PDF: razdoblja, izvanredni rokovi, ponovljeni redak drugog termina i poznate stavke kalendara (praznici, dani bez nastave, početak i kraj nastave, mreža dana, legenda) čitaju se točno. Dvotočka iza razdoblja bez pročitanih pisanih termina, naslov odjeljka koji nije mjesec, datum koji ne počinje u mjesecu svog odjeljka i redak drugog termina koji se ne slaže s pročitanim terminom idu na ručnu obradu.
- FPZ stranica: najava pisanih termina i najava prijave čitaju se cijele, a tablica datoteka kao cjelina: zaglavlje, pa redci s nazivom datoteke i datumom objave. Datum izvan tablice nepoznat je tekst. Naziv datoteke izvanrednog roka samo veže stranicu kao dodatni izvor; osmeroznamenkasti datum u nazivu (DDMMGGGG) mora postojati, a datum kojeg nema u kalendaru ide na ručnu obradu. Jedini poznati redak s oznakom druge duljine je doslovni redak `…Logistika - novi studij_071120026.pdf` sa stranice od 4. 12. 2026. (ne veže stranicu); svaka druga takva oznaka je nepoznat tekst.

Pokvarena datoteka stanja prošlog pokretanja zaustavlja alat umjesto da se tiho smatra prvim pokretanjem.

## Provjere

Datum izvan akademske godine, kraj prije početka, podtermin izvan roditelja, podtermin bez roditelja, ponovljen id i nevaljan datum ili vrijeme (dan koji ne postoji, sat izvan 0–23, minuta izvan 0–59, kraj vremena prije početka). Svaki nalaz provjere šalje fakultet na ručnu obradu, i kad je rok izostavljen (npr. isti id s različitim datumima). Akademska godina koja ne daje valjan raspon također ide na ručnu obradu. Jedina izostavljena stavka koja ne traži osobu je prethodni jesenski rok na početku FPZ kalendara, prije početka nastave; svako drugo razdoblje izvan godine je problem.

## Testovi

`tools/ispitni-rokovi/*.test.ts`, bez mreže, sa snimkama u `fixtures/`. Izlaz za ERF i FPZ mora biti jednak kalendaru iz Ductus#2063 (komentar 7396684518).

## Otvoreno

- GitHub Action po rasporedu (tjedno od svibnja do listopada, inače mjesečno) ide zasebnim PR-om jer nova datoteka u `.github/` čini PR kritičnim.
- Ostale sastavnice UNIZG-a nemaju provjeren URL ni pravila.
