# server/external/similarity

Područje iz [karte servera](../../../docs/server-map.md).

## Što radi

Klijent zasebnog servisa provjere podudarnosti (PODUDARNOST-SRV, D-260; repozitorij `ductura/Ductura-plagijat-cisto`, `src/servis/ugradnja.ts`).

- `createSimilarityClient` (`client.ts`) zove tri radnje servisa: `stanje` (izvještaj ili „nema”, ništa ne pokreće), `provjera` (pokreće) i `izvor` (pročitana stranica ili PDF s crvenom oznakom). Uz svaki poziv ide DOCX jedne inačice rada i odnos osobe koja pita; oboje je već provjerio pozivatelj. Poziv nosi zajedničku tajnu, ne slijedi preusmjeravanje, ima istek (`SIMILARITY_TIMEOUT_MS`) i granicu odgovora (`SIMILARITY_MAX_ANSWER_BYTES`).
- `similarityAnswerOf` (`report.ts`) prevodi odgovor servisa u imena našeg ugovora. Odgovor drugačiji od dogovorenog baca grešku s imenom polja, nikad s njegovom vrijednošću. Prvi rezultat, dok servis još pretražuje internet, je `done` s `internet.running: true`. Rad bez dovoljno teksta je `unreadable`, nikad 0 %. Poveznica izvora prolazi samo kao `http` ili `https`.

## Tko ga zove

`server/http/work-similarity`, koji daje `fetch`, adresu i tajnu.

## Koje podatke dira

Ništa trajno. Tekst rada i izvještaj postoje samo tijekom poziva; servis rad i pročitane stranice drži u memoriji najviše dva sata.

## Što izvozi

`createSimilarityClient`, `similarityAnswerOf`, obje granice i tipove (`index.ts`).

## Što ne smije uvoziti

Ništa iz drugih područja. Mapa nema nijednu adresu i ne zove globalni `fetch`.
