# Izvještaj modela raz-uloge-v1

Mjereno na ispitnom uzorku od 500 rečenica prema usklađenom ispitnom skupu (`ispitni-500.jsonl`; RAZ-ISPITNI-USKLADEN, opcija B). Gdje se slažu `provjera-500.jsonl` i drugi slijepi agent drugog modela, vrijedi njihova oznaka; gdje se razlikuju, presudio je treći slijepi agent. Oznake nije dao čovjek, pa prag mjeri slaganje s agentima.

Korpus: ductura/.github `docs/korpus` na 885cee1324c4c9d4faf6818e82e07c4a4b7f7dd5. Učeno na 3978 rečenica; 500 rečenica uzorka nije u učenju.

| Oznake                  | kappa | F1 teza | F1 metoda | F1 rezultat | F1 zaključak |
| ----------------------- | ----- | ------- | --------- | ----------- | ------------ |
| model                   | 0,35  | 0,57    | 0,53      | 0,45        | 0,14         |
| pravila (polazna točka) | 0,33  | 0,47    | 0,49      | 0,41        | 0,26         |

Model ne zadovoljava prag, pa ga poslužitelj ne koristi: `work.sentence-roles.get` odgovara `model_not_released` prije nego što pročita tekst.

Prag za puštanje (plan §6.5): kappa barem 0,7 i F1 barem 0,75 za svaku od četiri glavne oznake, prema ispitnom skupu.

Postavke učenja (najmanji broj pojavljivanja značajke, broj koraka, ujednačavanje oznaka) odabrane su s tri pokusa prema predprovjeri. Zato predprovjera ne smije postati ispitni skup, i zato se postavke ne ugađaju ni prema ispitnom skupu.

Slaganje agenata (kappa; `node scripts/korpus/agreement.mjs` u ductura/.github): `provjera-500` i drugi agent 0,44, drugi agent i predprovjera 0,81, `provjera-500` i predprovjera 0,46. Usklađeni skup prema `provjera-500` 0,50, prema drugom agentu 0,85. Treći agent presudio je 164 puta uz drugog agenta, 24 puta uz `provjera-500` i 37 puta uz nijednog. Kappa 0,44 među glasačima zato je donja procjena gornje granice za model, ne strop.

Usklađeni skup je blizu predprovjere (kappa 0,93), a prema predprovjeri su odabrane postavke učenja. Mjerenje modela prema njemu zato nije potpuno neovisno o tom izboru; to se navodi uz svaki rezultat.
