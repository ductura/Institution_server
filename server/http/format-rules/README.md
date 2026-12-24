# HTTP za pravila oblika (SRV-V17-FORMAT-RULES)

`createFormatRulesRoutesFor` montira tri inačice istog odgovora i popis stilova predaja; pravila se slažu iz postojećih čitanja, ništa se ne sprema.

- `GET /api/v1/student/assignments/{assignmentId}/format-rules`: `{wordMin, wordMax, minSources, requiredSections, citationStyle, font, size, spacing}`.
  - `wordMin`/`wordMax`: raspon riječi trenutačne verzije zadatka (`null` = otvoren kraj), iz čitača zahtjeva (SRV-22).
  - `requiredSections` i `citationStyle`: kostur zamrznut na zadatku (SRV-V17-TEMPLATE-ASSIGN); bez predloška `[]` i `fpzg`.
  - `minSources` je 0 (zadatak nema to polje).
  - `font`, `size`, `spacing` (SRV-LEKTA-VEZA): iz potvrđenih pravila paketa Lekte za profil ustanove (`lekta.profile`, SRV-7E; katalog `server/domain/lekta/paketi/`). Bez profila, bez paketa za profil ili bez potvrđenog pravila su `null`.
  - `facultyRules` (neobavezno, SRV-LEKTA-VEZA): `{profileId, packageVersion, citationStyle, rules}`; `rules` su sva pravila paketa `{ruleId, label, category, value, status}`, a `status` je `verified` ili `unverified`. Nepotvrđeno pravilo nikad ne puni `font`, `size`, `spacing` ni `citationStyle`. Bez profila ili paketa polja nema. Gornji `citationStyle` ostaje `fpzg` (širi enum bi slomio klijente).
  - Profil se čita tek nakon raspona riječi, pa tuđi zadatak ne doznaje ništa o paketu ustanove.
  - Tuđi zadatak, mentorski, nepoznat i neispravan id su isti 404 (C-23); upit je 422.

- `GET /api/v1/student/assignments/{assignmentId}/format-rules/v2` (ARH-E5): isti odgovor, ali je `citationStyle` stil koji vrijedi za studentov rad (`app.my_citation_style`): trenutačna postavka ustanove `citation.style`, i za predani rad. Stil se čita tek nakon što zadatak prođe provjeru pristupa. Prva inačica ostaje dok je web koristi i uvijek vraća `fpzg`.
- `GET /api/v1/student/assignments/{assignmentId}/format-rules/v3` (ARH-E5, D-332): isti odgovor, ali je `citationStyle` stil studentova rada (`app.my_submitted_citation_style`): za predani rad onaj koji je vrijedio u trenutku predaje, inače trenutačna postavka ustanove. Web koristi ovu inačicu; druga i dalje vraća trenutačnu postavku. Isto vrijedi za pravila fakulteta (`font`, `size`, `spacing`, `facultyRules`; LEKTA-PRAVILA-PRI-PREDAJI): za predani rad to su profil i izdanje Lekte zabilježeni pri predaji, a prve dvije inačice vraćaju današnja. Izdanje koje poslužitelj ne poznaje je 503, nikad druga pravila.
- `GET /api/v1/student/assignments/{assignmentId}/submissions/citation-styles` (ARH-E5, D-332): `{submissions: [{submissionId, citationStyle}]}`, stil svake vlastite predaje u trenutku te predaje, i povučene i vraćene na doradu, od najstarije (`app.my_submission_citation_styles`). Bez predaje je popis prazan; tuđi, nepoznat i neispravan id su isti 404.

Test: `format-rules.integration.test.ts`; predani rad preko stvarne baze: `../export/submitted-rules.pg.integration.test.ts`.
