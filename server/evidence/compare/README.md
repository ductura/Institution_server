# server/evidence/compare

Usporedba dviju verzija jednog rada (SRV-9E, Ductus#2028), dio područja `evidence` iz [Karte servera](../../../docs/server-map.md).

## Što radi

`compareWorkVersions(deps, documentId, from, to)` vraća razlike između revizije `from` i revizije `to` (`from < to`) po blokovima teksta (odlomak, naslov s razinom, stavka popisa, citat):

- oba teksta server rekonstruira iz evidencije, ne iz spremljenih tekstova kontrolnih točaka: segmente koje izvor navodi čita iz pohrane ustanove, svaki provjerava kao reprodukcija (kanonski oblik, navedeni hash, prethodni segment, isti dokument) i ponavlja ih od revizije 0 serverskim replayerom koraka koji daje pozivatelj (`deps.replayers`: `ductus-edit-steps-v1` nad dokumentom v1, `ductus-edit-steps-v1` nad dokumentom v2 i `ductus-edit-steps-v3` nad dokumentom v3, iz `external/storage`; `evidence` ga smije uvesti samo kao tip). Verzija dokumenta je iz `initialDocumentHash` prvog segmenta (revizija 0 dokumenta v2 daje v2, SRV-33B-POTROSACI kao SRV-33C), a čitač koraka iz zapisanog `captureContext.transactionFormat`; segment drugog formata je `unsupported_format`;
- replayer za svaki uklonjeni raspon provjerava zapisani `removedSha256` (B-12), pa nijedan tekst ne izlazi mimo te provjere;
- revizija r je dokument nakon prvih r segmenata: baza podiže reviziju samo kad prihvati segment jedinog paketa rada, jednu po segmentu;
- prekid u zapisu prije revizije `to` je `unavailable` (`record_break`): usporedba uvijek kreće od revizije 0 i ne nastavlja od kontrolne točke;
- pristup, presjek na predanoj reviziji i redak dnevnika pristupa nastavnika dolaze s izvorom reprodukcije (`app.read_replay_source`); vlasnik i nastavnik zadatka dobivaju isti odgovor (Ductus `docs/PRODUCT.md` §5 pravilo 5);
- razlika po blokovima je `diffBlocks` nad `blocksOf` obaju tekstova (opis niže).

`blocksOf(canonical)` čita kanonski dokument kao blokove u redoslijedu (odlomak, naslov s razinom, stavka popisa, citat) sa spojenim tekstnim čvorovima; drugi umetnuti čvorovi ne dodaju znak, a nepoznat oblik daje `null`. Blokovi v4 i v5 bez vlastite vrste u odgovoru prikazuju se kao tekst, jedan blok po čvoru, pa ih može prikazati i klijent koji zna samo te četiri vrste: numerirana stavka je stavka popisa (bez broja), a tablica (naslov, reci s tabulatorom između ćelija, izvor), blok koda, okvir, formula i slika (naslov, opis, izvor) su odlomak; prijelom stranice je prazan odlomak. `structuredBlocksOf` tablicu i blok koda daje s njihovim oblikom, a ostalo jednako. `diffBlocks(before, after)` vraća svaki blok obiju verzija jednom, kao nepromijenjen, uklonjen ili dodan, računato na onome što se prikazuje (vrsta, razina naslova, tekst), a za sliku i na samoj slici (`attachmentSha256`, koji ne izlazi u odgovor), pa je zamjena slike razlika i kad su joj naslov, opis i izvor isti ili prazni: zajednički početak i kraj ostaju nepromijenjeni, a sredina je najdulji zajednički podniz blokova; uklonjeni blok dolazi prije dodanog na istom mjestu.

`moveSummary(before, after, beforeIds, afterIds)` uz to daje `moves`: blokove istog `id`-a koji su premješteni (`moved`: isti prikazani sadržaj, drugo mjesto; razlika po blokovima ga i dalje pokazuje kao uklonjen + dodan, jer proširenje enuma `change` lomi ugovor) ili izmijenjeni (`changed`: isti `id`, drugi tekst ili druga slika; uz `formatting: true` samo drugi oblik ili početni broj stavke popisa, a blok ostaje `unchanged`). Svaki ima `from` i `to` (indeks bloka i najbliži naslov prije njega). Blok bez `id`-a ili s ponovljenim `id`-em ne spaja se. `compareWorkVersions` ih vraća kao `moves`, a `work.changes-since-review.get` ih izlaže kao neobavezno polje `moves` (API 1.209.0).

Granice veličine ulaza: kasnija revizija najviše `MAX_COMPARE_SEGMENTS` (10 000), pročitano najviše `MAX_COMPARE_READ_BYTES` (128 MiB), svaka verzija najviše `MAX_COMPARE_BLOCKS` (5000) blokova; iznad toga `too_large`. Kad tablica sredine prelazi `MAX_COMPARE_DIFF_CELLS`, sredina se daje cijela kao uklonjena pa dodana (točan, dulji odgovor).

Ishodi su vrijednosti: `ok`, `invalid_input` (prije čitanja; za slajdove i tablice nakon provjere pristupa i prvog segmenta, jer nemaju blokove teksta), `not_found` (tuđi, nepostojeći ili neispravan rad i revizija izvan zapisa, C-23), `unauthenticated`, `too_large`, `unavailable` sa zatvorenim razlogom za zapis servera.

Poznate granice: promjena koja ne dodaje znak (oznaka, navod u v2 i v3, fusnota, izgled tablice, numerirani popis pretvoren u popis s točkama) nije razlika; rad dokumenta v2 bilježi `ductus-edit-steps-v1` (v4 §9 t. 9) i čita se tim formatom nad dokumentom v2; potvrde segmenata ovdje se ne provjeravaju (provjerava ih predaja). Koje revizije ruta smije primiti otvoreno je pitanje (Ductus#2028, c.7041794229; `docs/PRODUCT.md` §5 pravilo 7).

## Tko ga zove

`server/http/work-compare` (`work.compare.get`, SRV-2004) i `server/http/comments` (promjene od zadnjeg pregleda). `readRecordTexts` (tekst iz već dopuštenog zapisa, bez provjere pristupa) zove i `server/evidence/own-reuse`.

## Koje podatke dira

Ništa ne piše. Čita izvor reprodukcije glavne baze kroz `ReplaySource` iz `server/database` i objekte segmenata u pohrani ustanove.

## Što izvozi

`compareWorkVersions`, `readRecordTexts`, `blocksOf`, `diffBlocks`, granice `MAX_COMPARE_SEGMENTS`, `MAX_COMPARE_READ_BYTES`, `MAX_COMPARE_BLOCKS`, `MAX_COMPARE_DIFF_CELLS` i tipove `CompareDeps`, `CompareResult`, `CompareUnavailableReason`, `CompareBlock`, `CompareChange`, `CompareEntry`.

## Što ne smije uvoziti

Ništa izvan dopuštenog za `evidence` u karti servera: `domain`, tipove iz `database` i `external/storage` (replayere samo kao tip, daje ih pozivatelj) i `isReplayDocumentId` iz `server/evidence/index.ts`.
