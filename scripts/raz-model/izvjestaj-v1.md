# Izvještaj modela raz-uloge-v1

Mjereno na ispitnom uzorku od 500 rečenica prema oznakama neovisnog slijepog agenta (`provjera-500.jsonl`; odluka vlasnika 18. 12. 2026.). Oznake nije dao čovjek.

Korpus: ductura/.github `docs/korpus` na dc003fc048ee89e28bc804aee3895dd03cf9dcd5. Učeno na 3978 rečenica; 500 rečenica uzorka nije u učenju.

| Oznake                  | kappa | F1 teza | F1 metoda | F1 rezultat | F1 zaključak |
| ----------------------- | ----- | ------- | --------- | ----------- | ------------ |
| model                   | 0,17  | 0,37    | 0,28      | 0,25        | 0,04         |
| pravila (polazna točka) | 0,17  | 0,35    | 0,35      | 0,19        | 0,12         |

Model ne zadovoljava prag, pa ga poslužitelj ne koristi: `work.sentence-roles.get` odgovara `model_not_released` prije nego što pročita tekst.

Dva neovisna slijepa agenta (predprovjera i ispitni skup) međusobno se slažu s kappa 0,46 na 500 rečenica. Model mjeren prema oznakama jednog od njih teško može biti bolji od toga.

Prag za puštanje (plan §6.5): kappa barem 0,7 i F1 barem 0,75 za svaku od četiri glavne oznake, prema ispitnom skupu.

Postavke učenja (najmanji broj pojavljivanja značajke, broj koraka, ujednačavanje oznaka) odabrane su s tri pokusa prema predprovjeri. Zato predprovjera ne smije postati ispitni skup: mjerenje prema `provjera-500.jsonl` prvo je neovisno mjerenje modela.
