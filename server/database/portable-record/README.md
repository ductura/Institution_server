# server/database/portable-record

Izvor prenosivog zapisa jedne predaje (SRV-1312, plan M7.10), samo za studenta koji ju je predao.

## Što radi

U jednoj transakciji pod `withActor` zove tri postojeća čitanja, pa o svakom odlučuje sesija:

- `app.read_submission_receipt`: samo vlastita potvrda pozivatelja; tuđa, nepoznata i predaja bez potvrde daju isti `not_found` (C-23);
- `app.read_work_export`: točni spremljeni bajtovi teksta predane revizije, za vlasnika rada (zadatak za vježbu nema izvoz, pa ni zapis: `not_found`);
- `app.public_receipt_verification`: čitanje javne provjere (SRV-9B) koje navodi ključ kojim je potvrda potpisana.

Ne piše ništa i ne uvodi novu funkciju baze. Svaki redak se provjerava prije izlaska iz mape; potvrdu (JCS, digest, potpis) i otisak teksta provjerava graditelj u `server/downloads/portable-record`.

## Portfelj procesa (NF-PORTFELJ)

`createPortfolioReader` (`portfolio.ts`) čita portfelj kroz cijeli studij: radove koje je student sam imenovao (`assignmentIds`, 1 do `MAX_PORTFOLIO_WORKS` = 30, bez ponavljanja; inače `invalid`). U jednoj transakciji pod `withActor`:

- `institution.student_archive()`: pozivateljevi radovi s kolegijem, akademskom godinom i naslovom zadatka (NF-S-ARHIVA-SRV);
- `app.my_submission_state(zadatak)`: trenutačna potvrđena predaja i njezina potvrda;
- `readPortableRecordIn`: ista tri čitanja kao zapis jedne predaje.

Rad koji nije u pozivateljevoj arhivi, nema potvrđenu predaju ili nema prenosivi zapis daje `not_found` za cijeli portfelj, nikad kraći portfelj; tuđi rad čita se isto kao nepoznat (C-23). Ne piše ništa i ništa ne sprema.

Poznata granica: `app.my_submission_state` i `app.read_work_export` traže otvoreno članstvo u kolegiju, pa rad iz kolegija iz kojeg je student izašao zasad daje `not_found`. Proširenje traži novu funkciju baze (nova prava) i ide zasebno uz odluku.

## Zapis ocjene (OC-83)

`createGradeRecordReader` (`grade-record.ts`) u jednoj transakciji pod `withActor` čita samo ono što student već smije čitati: objavljene ocjene, zadnje objavljeno obrazloženje s njegovom rubrikom, podatke iz arhive, važeću predaju i njezin tekst, objavljene komentare i izjavu vezanu uz predaju. Nova funkcija baze nije dodana. Neobjavljena ocjena, tuđi i nepoznat rad i nastavnik rada čitaju se jednako, kao `not_found` (C-23). Redak neočekivanog oblika je `unavailable` sa zatvorenim razlogom, nikad kraći zapis.

Poznata granica: kao i kod portfelja, nakon izlaska iz kolegija daje `not_found`.

## Tko ga zove

`server/http/portable-record` s tokenom sesije iz kolačića (`index.ts`, `process-portfolio.ts` i `grade-record.ts`).

## Koje podatke dira

Samo čita, kroz navedene funkcije. Nikad ne piše.

## Što izvozi

`createPortableRecordReader`, `createPortfolioReader`, `createGradeRecordReader`, `MAX_PORTFOLIO_WORKS`, `portfolioSelectionOf` i tipove iz `index.ts`.

## Što ne smije uvoziti

Vrijede rubovi iz [karte servera](../../../docs/server-map.md).
