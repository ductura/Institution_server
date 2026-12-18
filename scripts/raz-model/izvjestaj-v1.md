# Izvještaj modela raz-uloge-v1

**Privremeno.** Ispitni skup (`provjera-500.jsonl`, slijepe oznake neovisnog agenta) još ne postoji. Mjereno je prema predprovjeri (`predprovjera-agent-500.jsonl`), prema kojoj su odabrane postavke učenja. To je samo procjena i ne pušta model.

Korpus: ductura/.github `docs/korpus` na be2be65eadda93485671f0fe2141990b0a3da281. Učeno na 3978 rečenica; 500 rečenica uzorka nije u učenju.

| Oznake                  | kappa | F1 teza | F1 metoda | F1 rezultat | F1 zaključak |
| ----------------------- | ----- | ------- | --------- | ----------- | ------------ |
| model                   | 0,35  | 0,58    | 0,54      | 0,44        | 0,13         |
| pravila (polazna točka) | 0,33  | 0,48    | 0,50      | 0,40        | 0,29         |

Prag za puštanje (plan §6.5): kappa barem 0,7 i F1 barem 0,75 za svaku od četiri glavne oznake, prema ispitnom skupu.

Postavke učenja (najmanji broj pojavljivanja značajke, broj koraka, ujednačavanje oznaka) odabrane su s tri pokusa prema predprovjeri. Zato predprovjera ne smije postati ispitni skup: mjerenje prema `provjera-500.jsonl` prvo je neovisno mjerenje modela.
