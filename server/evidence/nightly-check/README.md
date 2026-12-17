# server/evidence/nightly-check

Noćna provjera cjelovitosti dnevnika pisanja (SRV-DNEVNIK-NOCNA-PROVJERA; Daniel 13. 12. 2026., „brutalnije”, t. 3).

## Što radi

- `nightlyChainCheckJob(deps)` je posao rasporeda radnika (`registerScheduledJob`, SRV-1303), registrira se s `registerNightlyChainCheck(register, deps)` kao dnevni korijen. Ime `evidence_nightly_chain_check`, termin od ponoći UTC jednom dnevno; termin provjerava dan prije (`nightlyCheckDay`), nikad sat u trenutku izvođenja.
- Za taj dan posao kroz port popisa (`listWorks`, stranice po 500, poredano po ID-u, kursor iza zadnjeg) uzima svaki paket evidencije koji je tog dana primio odsječak ili kojem je tog dana potpisana potvrda odsječka i za svaki kroz port lanca (`readChain`) čita lanac do zadnjeg potvrđenog odsječka (zadnji čija je potvrda potpisana, kao izvoz evidencije). Lanac provjerava `verifyEvidenceChainSource` iz `../chain-verify`, istom funkcijom kao `pnpm evidence:verify --chain`: hash lanac prema zabilježenoj glavi, potvrda uz svaki odsječak i replay koraka. Posao u izvoru lanca (`ChainSource.expected`) predaje očekivani paket (ID s popisa) i domenu radnika (`evidenceDomainId` iz sastava, nikad iz zapisa), pa se i prva potvrda uspoređuje s njima, pa potvrda drugog paketa ili druge domene nije potvrda tog rada: alarm `receipt_segment_mismatch` za taj rad, ne pad noći. Isto vrijedi za nesklad koji je čitač lanca već našao (`receiptMismatch` u lancu).
- Rezultat je broj provjerenih radova (povratna vrijednost posla) i sažetak `{ day, checked, broken, gone, pendingSegments }`. Svaki prekid je jedan alarm `{ day, evidencePackageId, problem, at }`: zatvoreni kod i mjesto (odsječak, događaj, zatvoreni razlog ili ime polja potvrde) te neprozirni ID paketa, nikad odsječak, tekst, osoba ni ključ. `nightlyChainCheckLogSinks(log)` alarm piše kao zapis razine `error` `evidence.nightly_chain_check.alarm`, a sažetak kao `evidence.nightly_chain_check.pass` (razina `error` kad je ijedan rad prekinut, inače `info`).
- Posao ništa ne piše, pa traži probni prolaz (`mode: "dry-run"`, nije na `EXECUTE_ALLOWED`): `candidates` je sama provjera, `execute` isto. Paket koji je nestao od popisa (`not_found`, brisanje) broji se kao `gone`, ne kao prekid. Odsječci čija potvrda još čeka potpis broje se (`pendingSegments`), a provjerava ih termin dana u kojem je potvrda potpisana, jer ga port popisa tada ponovno navodi (zadnji odsječci pred ponoć, cijeli dan kad radnik potpisa zastane). Dan s odsječcima na čekanju je zapis razine `warn`.
- Rad koji se ne može pročitati nikad se ne broji kao provjeren: termin pada zatvorenim kodom (`chain_unavailable`), kao i neispravan odgovor popisa (`works_malformed`), nedostupan popis (`works_unavailable`), više od 1 000 000 radova (`too_many_works`), termin koji nije ponoć (`day_invalid`) i prekinut signal (`aborted`). Izvođač u radniku (`server/worker/nightly-chain-check`) zatvoreni kod čita iz `code` greške (`NightlyChainCheckError`). Provjera jednog rada koja baci iznimku je alarm tog rada (`check_threw`), a ostali radovi dana se i dalje provjeravaju. Alarm ili sažetak koji baci grešku ne poništava provjeru.

## Tko ga zove

Sastavljač radnika (`server/http/worker-composition.ts`, SRV-DNEVNIK-WORKER-PRAVA): registrira posao s portovima `createNightlyChainReader` (`server/worker/nightly-chain-check`) nad čitanjima radnika (`server/database/worker-nightly-chain`, migracija `20261223400000`) i pohranom ustanove, a izvodi ga radnik `nightly-chain-check` jednom dnevno.

## Koje podatke dira

Ništa izravno: čita samo kroz dva porta koja daje sastavljač. Ne otvara rutu i ne traži prava.

## Otvoreno

Port popisa u radniku (`server/worker/nightly-chain-check`) pita bazu za pakete s odsječkom prihvaćenim u danu ili dan prije, jer baza ne bilježi kad je potvrda potpisana: odsječak koji je u ponoć čekao potpis provjerava se idući termin. Točno „potpisano u danu” traži stupac vremena potpisa u `evidence.receipt` i izmjenu `app.worker_attach_receipt_signature` (promjena sheme na kritičnoj putanji, zaseban zadatak uz vlasnika).

## Zatvoreni nalazi

Nalaz neovisnog pregleda `sigurnosni-nalazi#100` (pregled PR-a #1610) zatvoren je kodom: vezanje lanca uz paket s popisa i domenu radnika (`ChainSource.expected`, testovi u `tests/unit/evidence/nocna-provjera.test.ts`). Opis je privatan; potvrdu zatvaranja daje vlasnik ili sigurnosni prolaz.

## Što izvozi

`nightlyChainCheckJob`, `registerNightlyChainCheck`, `runNightlyChainCheck`, `nightlyCheckDay`, `nightlyChainCheckLogSinks`, `NightlyChainCheckError`, konstante `NIGHTLY_CHAIN_CHECK_JOB`, `NIGHTLY_CHAIN_CHECK_EVERY_MS`, `NIGHTLY_CHAIN_CHECK_PAGE`, `MAX_NIGHTLY_CHAIN_CHECK_WORKS`, `NIGHTLY_CHAIN_ALARM_EVENT`, `NIGHTLY_CHAIN_PASS_EVENT` i tipove portova i rezultata.

## Što ne smije uvoziti

Kao područje `evidence`: `domain` (samo tipovi), `log` (samo tip) i susjedne mape `../chain-verify`, `../daily-root`. Ne imenuje mapu reda (`server/database/queue`): oblik definicije posla napisan je ovdje (`server/database/registry-boundary.test.ts`).

Testovi: `tests/unit/evidence/nocna-provjera.test.ts` (namjerno pokvaren odsječak daje alarm, ispravan ne; isti odgovor kao CLI; posao kroz stvarni raspored) i `tests/unit/evidence/nocna-provjera-radnik.test.ts` (posao kako ga montira radnik, kroz adapter baze, čitač lanca i izvođača).
