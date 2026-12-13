# server/evidence/nightly-check

Noćna provjera cjelovitosti dnevnika pisanja (SRV-DNEVNIK-NOCNA-PROVJERA; Daniel 13. 12. 2026., „brutalnije”, t. 3).

## Što radi

- `nightlyChainCheckJob(deps)` je posao rasporeda radnika (`registerScheduledJob`, SRV-1303), registrira se s `registerNightlyChainCheck(register, deps)` kao dnevni korijen. Ime `evidence_nightly_chain_check`, termin od ponoći UTC jednom dnevno; termin provjerava dan prije (`nightlyCheckDay`), nikad sat u trenutku izvođenja.
- Za taj dan posao kroz port popisa (`listWorks`, stranice po 500, poredano po ID-u, kursor iza zadnjeg) uzima svaki paket evidencije koji je tog dana primio odsječak ili kojem je tog dana potpisana potvrda odsječka i za svaki kroz port lanca (`readChain`) čita lanac do zadnjeg potvrđenog odsječka (zadnji čija je potvrda potpisana, kao izvoz evidencije). Lanac provjerava `verifyEvidenceChainSource` iz `../chain-verify`, istom funkcijom kao `pnpm evidence:verify --chain`: hash lanac prema zabilježenoj glavi, potvrda uz svaki odsječak i replay koraka.
- Rezultat je broj provjerenih radova (povratna vrijednost posla) i sažetak `{ day, checked, broken, gone, pendingSegments }`. Svaki prekid je jedan alarm `{ day, evidencePackageId, problem, at }`: zatvoreni kod i mjesto (odsječak, događaj, zatvoreni razlog ili ime polja potvrde) te neprozirni ID paketa, nikad odsječak, tekst, osoba ni ključ. `nightlyChainCheckLogSinks(log)` alarm piše kao zapis razine `error` `evidence.nightly_chain_check.alarm`, a sažetak kao `evidence.nightly_chain_check.pass` (razina `error` kad je ijedan rad prekinut, inače `info`).
- Posao ništa ne piše, pa traži probni prolaz (`mode: "dry-run"`, nije na `EXECUTE_ALLOWED`): `candidates` je sama provjera, `execute` isto. Paket koji je nestao od popisa (`not_found`, brisanje) broji se kao `gone`, ne kao prekid. Odsječci čija potvrda još čeka potpis broje se (`pendingSegments`), a provjerava ih termin dana u kojem je potvrda potpisana, jer ga port popisa tada ponovno navodi (zadnji odsječci pred ponoć, cijeli dan kad radnik potpisa zastane). Dan s odsječcima na čekanju je zapis razine `warn`.
- Rad koji se ne može pročitati nikad se ne broji kao provjeren: termin pada zatvorenim kodom (`chain_unavailable`), kao i neispravan odgovor popisa (`works_malformed`), nedostupan popis (`works_unavailable`), više od 1 000 000 radova (`too_many_works`), termin koji nije ponoć (`day_invalid`) i prekinut signal (`aborted`). Sastavljač predaje `fail: (code) => new ScheduledJobError(code)`. Provjera jednog rada koja baci iznimku je alarm tog rada (`check_threw`), a ostali radovi dana se i dalje provjeravaju. Alarm ili sažetak koji baci grešku ne poništava provjeru.

## Tko ga zove

Sastavljač radnika (`server/http/worker-composition.ts`) kad postoje portovi popisa i lanca. Dok čitanje baze za radnika ne postoji (otvoreno, niže), posao nije montiran u proces.

## Koje podatke dira

Ništa izravno: čita samo kroz dva porta koja daje sastavljač. Ne otvara rutu i ne traži prava.

## Otvoreno

Radnik (`ductus_worker`) danas nema čitanje (a) paketa s odsječcima prihvaćenima u danu ni (b) potpisanih potvrda v2 uz odsječke; postojeće `app.worker_package_chain` daje samo hasheve, glavu i početni dokument. Adapter portova treba novu funkciju za čitanje (SECURITY DEFINER, `ductus_worker`), a to su nova prava: zaseban zadatak uz Danielovo ODOBRENO, zajedno s montiranjem u sastavljač radnika.

Nalaz neovisnog pregleda samo s ID-em: `sigurnosni-nalazi#100` (pregled PR-a #1610). Opis je privatan i nije dostupan oblaku; stanje `otvoreno`, zatvara vlasnik ili sigurnosni prolaz.

## Što izvozi

`nightlyChainCheckJob`, `registerNightlyChainCheck`, `runNightlyChainCheck`, `nightlyCheckDay`, `nightlyChainCheckLogSinks`, `NightlyChainCheckError`, konstante `NIGHTLY_CHAIN_CHECK_JOB`, `NIGHTLY_CHAIN_CHECK_EVERY_MS`, `NIGHTLY_CHAIN_CHECK_PAGE`, `MAX_NIGHTLY_CHAIN_CHECK_WORKS`, `NIGHTLY_CHAIN_ALARM_EVENT`, `NIGHTLY_CHAIN_PASS_EVENT` i tipove portova i rezultata.

## Što ne smije uvoziti

Kao područje `evidence`: `domain` (samo tipovi), `log` (samo tip) i susjedne mape `../chain-verify`, `../daily-root`. Ne imenuje mapu reda (`server/database/queue`): oblik definicije posla napisan je ovdje (`server/database/registry-boundary.test.ts`).

Testovi: `tests/unit/evidence/nocna-provjera.test.ts` (namjerno pokvaren odsječak daje alarm, ispravan ne; isti odgovor kao CLI; posao kroz stvarni raspored).
