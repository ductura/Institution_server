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

- **Model uloga rečenica** (`model/`, RAZ-3-MODEL): linearni model (multinomna logistička regresija) koji svakoj rečenici bloka daje jednu od uloga iz plana §4.1 (`model/labels.json`).
  - Ulaz je samo tekst: korijeni riječi i parovi korijena, brojevi, navod, duljina, mjesto u bloku i uloga prethodne rečenice. Podaci o nastanku rada nikad ne ulaze (plan §3.2).
  - Težine su verzionirana datoteka `model/weights-v1.json`. Piše ju `scripts/raz-model/train.ts` iz javnog korpusa RAZ-1, a uzorak od 500 rečenica u učenje ne ulazi. Isti korpus daje iste bajtove, a isti tekst iste uloge.
  - Izlaz je uloga po rečenici i verzija modela, nikad broj, udio ni vjerojatnost.
  - Model v1 nije pušten (kappa 0,35, izvještaj u `scripts/raz-model/izvjestaj-v1.md`). `roleModelReleased` (`model/release.ts`) o tome odlučuje iz mjerenja: vrijedi samo mjerenje iste verzije modela prema usklađenom ispitnom skupu `ispitni-500.jsonl` (ductura/.github), na svih 500 rečenica, s kappa barem 0,7 i F1 barem 0,75 za četiri glavne uloge (plan §6.5). Sve drugo znači da nije.
- **Uloge rada** (`model/roles.ts`, RAZ-4-ULOGE-SRV): `sentenceRolesOf` svakoj rečenici blokova koje preda pozivatelj daje blok, raspon i ulogu. Naslov se modelu ne daje: njegove rečenice su `other`. Na žici su engleske šifre (`ROLE_CODES`, istim redom kao `labels.json`).

Nema procjene, broja ni zaključka o studentu ili nastanku rada (Ductus `docs/PRODUCT.md` §5). Ništa ne uvozi izvan mape.

## Tko ga zove

U kodu još nitko. Ruta `work.sentence-roles.get` (RAZ-4) čeka ugovor; uloge će čitati preko `server/text-analysis/model/index.ts`, a prije čitanja teksta provjeriti `ROLE_MODEL_V1_RELEASED`.

## Otvoreno

- **Model v1 uči na slabim oznakama pravila iz RAZ-1, pa ih uglavnom ponavlja.** Prema usklađenom ispitnom skupu (`ispitni-500.jsonl` u ductura/.github, oznake slijepih agenata) model ima kappa 0,35, a pravila 0,33; prag je 0,7 (`scripts/raz-model/izvjestaj-v1.md`). Skup je blizu predprovjere prema kojoj su odabrane postavke učenja, pa to mjerenje nije potpuno neovisno. Da model prijeđe prag, učenju trebaju bolje oznake od pravila. Ta odluka je otvorena.

Popisi kratica i nastavaka su početni. Proširuju se samo uz test, prema greškama izmjerenima na javnom korpusu (RAZ-1).
