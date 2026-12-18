# server/text-analysis

Rečenice i oblici riječi hrvatskog teksta (RAZ-2-RECENICE-SRV), prvi korak plana [Razumijevanje rada bez slanja AI-ju](https://github.com/ductura/.github/blob/main/docs/plan/RAZUMIJEVANJE-RADA-ML.md) (§4.1). Samo čiste funkcije, bez I/O-a, bez modela i bez vanjske usluge.

- **`splitSentences`** (`split.ts`): jedan blok teksta (odlomak, naslov, stavka popisa) podijeljen na rečenice. Svaka ima raspon u kodnim točkama, istoj jedinici kao `evidence.origin_segment` i `char_length`, pa se rečenica i segment podrijetla istog bloka mogu preklopiti.
  - Rečenica završava na „.”, „!”, „?” ili tri točke; zatvorni navodnici i zagrade idu s njom.
  - Kraj vrijedi kad slijedi razmak i početak nove rečenice: veliko slovo, broj, otvorni navodnik, zagrada ili crtica.
  - Točka iza kratice s popisa `ABBREVIATIONS` ili iza jednog slova (inicijal, „d.o.o.”) rečenicu ne završava.
- **`foldHr`**, **`wordsOf`** (`fold.ts`): oblik za usporedbu: mala slova, bez dijakritika, „đ” kao „dj”. Kod poslužitelja ne smije sadržavati slova izvan ASCII-ja (lint `local/hardcoded-text`), pa sva pravila ove mape čitaju taj oblik. Izvorni tekst se ne mijenja.
- **`stemHr`** (`stem.ts`): lagani stemmer. Skida jedan nastavak s popisa `ENDINGS`, najdulji koji ostavlja barem tri slova.
  - Imenice i pridjevi imaju prednost, pa se glagolski nastavci koji su ujedno i oblici imenica („-ati” u „rezultati”) ne skidaju.
  - Služi za značajke i ključne izraze, nikad za tekst koji čovjek čita.

Nema procjene, broja ni zaključka o studentu ili nastanku rada (Ductus `docs/PRODUCT.md` §5). Ništa ne uvozi izvan mape.

## Tko ga zove

Još nitko. Sljedeći koraci plana (RAZ-3 model uloga, RAZ-4 ruta) čitat će ga preko `server/text-analysis/index.ts`.

## Otvoreno

Popisi kratica i nastavaka su početni. Proširuju se samo uz test, prema greškama izmjerenima na javnom korpusu (RAZ-1).
