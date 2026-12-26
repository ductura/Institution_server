# server/domain/faculty-profiles

Koja Lektina pravila fakultet ima za vrstu rada (FAK-3-SRV, plan napada [Ductus#2098](https://github.com/danielrisavi77-create/Ductus/issues/2098)). Čisti podaci i funkcija, bez I/O-a. Isti su podaci u tablici `institution.rules_profile`, iz koje `institution.work_rules_of` određuje pravila jednog rada; jednakost čuva `server/database/work-rules/rules-profile.integration.test.ts`. Kad se podaci ovdje promijene, treba i migracija. Još ih ništa ne koristi.

`facultyProfileOf` vraća:

- `one`: upute vrijede za sve studije fakulteta na toj razini. `confirmed` je `false` dok je Lekta potvrdila samo dio njih;
- `choose`: upute postoje, ali ovise o studiju, ili je jedini profil samo za odsjek, zavod ili kolegij. Ništa se ne bira. Tako je i za esej i kratki rad: Lekta za njih nema upute, pa se studentu nude one za seminarski rad (D-349);
- `none`: nema uputa koje poslužitelj može dati.

## Podaci

- `rows.ts`: svi Lektini profili. Piše ga `scripts/lekta-fakulteti.ts` iz Lektina `verified-profiles-index.json`.
- `reviewed.ts`: profili kojima su 24. 12. 2026. (a `erf`, `ferit`, `fizos`, `foi`, `foozos`, `pbf`, `ptfos` i `zvu` ponovno 26. 12. 2026., uz Lektu 2.2.70) pregledani popis studija i napomena u Lekti te naslov i doseg svakog dokumenta iz `izvori` paketa (ne samo izvora koji Lekta navodi), i koji vrijede za cijeli fakultet. Profil izvan popisa ne primjenjuje se sam. Dvojben nije na popisu: `fsb-zavrsni` (jedna katedra), `fer-zavrsni` (jedan zavod), `oss-zavrsni` (društveni studiji), `algebra-zavrsni` (bez dizajnerskih studija).
  Dokumenti su skinuli i: `efzg-seminarski` (pravilnik samo za dva preddiplomska studija), `fgag-*` (predlošci i protokol za građevinarstvo), `fpzpu-diplomski` (paket stoji na pravilniku Sveučilišta u Puli koji uređuje samo završne radove), `fpzpu-zavrsni` (isti pravilnik vrijedi za sve prijediplomske studije, ali Lektina napomena navodi drukčije margine od paketa; skinut dok Lekta to ne uskladi), `kbfst-diplomski` (teološko-katehetski studij), `vub-diplomski` (upute za studij sestrinstva; pročitana je kopija u Lektinu repozitoriju), `zsem-diplomski` (MBA), `logri-diplomski` (smjernice preddiplomskog studija), `vss-diplomski` (upute za završni rad) i `pmf-doktorski` (odsjeci imaju vlastite upute koje još nisu preuzete).
  Profili koje je dodala Lekta 2.2.70 (`efzg-integrirani-*`, `fizos-zavrsni`, `foozos-zavrsni`, `kbfst-zavrsni`, `kifst-zavrsni`, `medri-mld-zavrsni`, `pbf-zavrsni`, `ptfos-zavrsni`, `tvz-*`) još nisu pregledani za cijeli fakultet, pa se samo nude.
  Ostali su, uz razlog: `vnt-zavrsni` (Upravni studij traži bilješke, a ostali navode u tekstu, ali paket nema pravilo o citiranju; ostala pravila vrijede za sve), `vnt-diplomski` (razlika vrijedi samo za završni rad) i `foozos-diplomski` (ista tehnička uputa vrijedi i za rad bez empirijskog dijela).

Uz svaki pregledani profil je otisak onoga što je pregledano: red iz `rows.ts` i SHA-256 dokumenata iz kojih su pravila. Kad novo izdanje Lekte promijeni nešto od toga, test imenuje profil i traži nov pregled.

## Granice

- Pregledani su naslov i doseg dokumenata, a ne ponovno svako pravilo u njima. LaTeX predlošci u `.rar` (`mathos-*`) nisu otvarani; njihovi pravilnici jesu.
- Doktorski profili stoje na dokumentu sveučilišta, koji obvezuje sve sastavnice. Ima li fakultet uz njega i strožu vlastitu uputu, Lekta za neke još nije provjerila.
- Lektina napomena nije u otisku, pa njezina promjena ne traži nov pregled.
- Profil bez paketa pravila ne nudi se, ali se broji: fakultet s dvama profilima nema jedan jedini.
- Vrste `project` i `article` ne postoje među vrstama zadataka, pa se ne biraju.

## Postavka ustanove

- Domena koju dijeli više fakulteta: postavka vrijedi samo za radove fakulteta kojem profil pripada.
- Domena jednog fakulteta: vrijedi i profil drugog fakulteta, jer je to izričita odluka te ustanove.
- Uvijek mora odgovarati vrsti rada, a na esej i kratki rad ne primjenjuje se.
