# server/domain/sources

Provjera postoji li referenca rada u javnom katalogu (SRV-LEKTA-REFERENCA). Čiste funkcije bez I/O-a; pravila su preuzeta iz Lekte (`src/citations/verify-existence.ts`): pronađeno od 0,80, vjerojatno od 0,60 (Dice nad bigramima naslova, +0,05 kad je godina unutar jedne).

- **Ishod je „nije pronađeno”, nikad „izmišljeno”.** Izostanak u katalogu nije dokaz da izvor ne postoji. Domaći izvor (završni rad, zbornik, hrvatski grad) bez pogotka daje `not_indexed`: provjeri ručno.
- **Odlazi samo `referenceQuery`:** naslov, prezimena autora i godina. Tekst rada ne ulazi u ove funkcije.
- **Mreža nije ovdje.** Kandidate daje `server/source-lookup` (Crossref, bez ključa); ova mapa samo presuđuje.
- **Montirano** na `POST /api/v1/student/assignments/{assignmentId}/sources/{sourceId}/existence` (`server/http/work-sources/existence.ts`, SRV-LEKTA-REFERENCA-RUTA); HTTP uvozi kroz `server/database/index.ts` jer `http` ne smije uvoziti `domain`. Bodovi (`score`) ne idu na žicu.

Ništa ovdje ne ocjenjuje, ne rangira i ne blokira predaju (D-222).
