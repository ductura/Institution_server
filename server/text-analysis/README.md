# server/text-analysis

Rečenice i oblici riječi hrvatskog teksta (RAZ-2-RECENICE-SRV), prvi korak plana [Razumijevanje rada bez slanja AI-ju](https://github.com/ductura/.github/blob/main/docs/plan/RAZUMIJEVANJE-RADA-ML.md) (§4.1). Samo čiste funkcije, bez I/O-a i bez vanjske usluge.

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
  - Uz težine je zapisano mjerenje prema ispitnom skupu (`measurement`). `roleModelReleased` (`model/release.ts`) iz njega odlučuje je li model pušten: samo mjerenje prema usklađenom ispitnom skupu `ispitni-500.jsonl` (ductura/.github), na svih 500 rečenica, s kappa barem 0,7 i F1 barem 0,75 za četiri glavne uloge (plan §6.5). Sve drugo, i svaka neobična vrijednost, znači da nije.
  - Model v1 nije pušten: prema ispitnom skupu kappa je 0,35 (`scripts/raz-model/izvjestaj-v1.md`).
- **Uloge rada** (`model/roles.ts`, `blocks.ts`, RAZ-4-ULOGE-SRV): `workTextBlocks` daje tekstne blokove provjerenog dokumenta istim redom i s istim tekstom kao nastavnikov brzi pregled (navod u obliku FPZG), a `sentenceRolesOf` svakoj rečenici daje blok, raspon i ulogu. Naslov se modelu ne daje: njegove rečenice su `other`. Na žici su engleske šifre (`ROLE_CODES`, istim redom kao `labels.json`).

Nema procjene, broja ni zaključka o studentu ili nastanku rada (Ductus `docs/PRODUCT.md` §5). Uvozi samo `domain` (tekstni blokovi dokumenta i stil navoda FPZG) i riječ za neizravni navod iz `locales/`.

## Tko ga zove

- `server/teacher-questions` (u testovima, stvarni alati za tekst).
- `server/http/sentence-roles` (`work.sentence-roles.get`, RAZ-4). Dok model nije pušten, ruta odgovara 409 `model_not_released` i ne čita tekst.
- `scripts/raz-model/train.ts` čita `server/text-analysis/model/index.ts`.

## Otvoreno

- **Model v1 uči na slabim oznakama pravila iz RAZ-1, pa ih uglavnom ponavlja.** Prema usklađenom ispitnom skupu model ima kappa 0,35, a pravila 0,33; prag je 0,7. Skup je blizu predprovjere prema kojoj su odabrane postavke učenja, pa to mjerenje nije potpuno neovisno. Da model prijeđe prag, učenju trebaju bolje oznake od pravila.
- **Glasači usklađenog skupa (`provjera-500` i drugi slijepi agent) slažu se s kappa 0,44.** To je donja procjena gornje granice za model, ne strop: `provjera-500` odstupa od dvaju neovisnih agenata, a treći agent u sporovima je 164 puta presudio uz drugog agenta i 24 puta uz `provjera-500`. Prag ostaje 0,7 (orkestrator, 18. 12. 2026.).

Popisi kratica i nastavaka su početni. Proširuju se samo uz test, prema greškama izmjerenima na javnom korpusu (RAZ-1).
