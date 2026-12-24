# server/domain/faculty-profiles

Koja Lektina pravila fakultet ima za vrstu rada (FAK-3-SRV, plan napada [Ductus#2098](https://github.com/danielrisavi77-create/Ductus/issues/2098)). Čisti podaci i funkcija, bez I/O-a. Još ih ništa ne koristi.

`facultyProfileOf` vraća:

- `one`: upute vrijede za sve studije fakulteta na toj razini. `confirmed` je `false` dok je Lekta potvrdila samo dio njih;
- `choose`: upute postoje, ali ovise o studiju, ili je jedini profil samo za odsjek, zavod ili kolegij. Ništa se ne bira. Tako je i za esej i kratki rad: Lekta za njih nema upute, pa se studentu nude one za seminarski rad (D-349);
- `none`: nema uputa koje poslužitelj može dati.

## Podaci

- `rows.ts`: svi Lektini profili. Piše ga `scripts/lekta-fakulteti.ts` iz Lektina `verified-profiles-index.json`.
- `reviewed.ts`: profili kojima je 24. 12. 2026. pregledan naslov izvora, popis studija i napomena u Lekti, i koji vrijede za cijeli fakultet. Profil izvan popisa ne primjenjuje se sam. Dvojben nije na popisu: `fsb-zavrsni` (jedna katedra), `fer-zavrsni` (jedan zavod), `oss-zavrsni` (društveni studiji), `algebra-zavrsni` (bez dizajnerskih studija).

Uz svaki pregledani profil je otisak onoga što je pregledano: red iz `rows.ts` i SHA-256 dokumenata iz kojih su pravila. Kad novo izdanje Lekte promijeni nešto od toga, test imenuje profil i traži nov pregled.

## Granice

- Pregledani su podaci u Lekti, a ne svaki izvorni dokument ponovno.
- Profil bez paketa pravila ne nudi se, ali se broji: fakultet s dvama profilima nema jedan jedini.
- Vrste `project` i `article` ne postoje među vrstama zadataka, pa se ne biraju.
