# server/evidence/nightly-check

Noćna provjera cjelovitosti dnevnika pisanja (SRV-DNEVNIK-NOCNA-PROVJERA; Daniel 13. 12. 2026., „brutalnije”, t. 3).

## Što radi

- `nightlyChainCheckJob(deps)` je posao rasporeda radnika (`registerScheduledJob`, SRV-1303), registrira se s `registerNightlyChainCheck(register, deps)` kao dnevni korijen. Ime `evidence_nightly_chain_check`, termin od ponoći UTC jednom dnevno; termin provjerava dan prije (`nightlyCheckDay`), nikad sat u trenutku izvođenja.
- Za taj dan posao kroz port popisa (`listWorks`, stranice po 500, poredano po ID-u, kursor iza zadnjeg) uzima svaki paket evidencije koji je tog dana primio odsječak ili kojem je tog dana potpisana potvrda odsječka i za svaki kroz port lanca (`readChain`) čita lanac do zadnjeg potvrđenog odsječka (zadnji čija je potvrda potpisana, kao izvoz evidencije). Lanac provjerava `verifyEvidenceChainSource` iz `../chain-verify`, istom funkcijom kao `pnpm evidence:verify --chain`: hash lanac prema zabilježenoj glavi, potvrda uz svaki odsječak i replay koraka. Posao u izvoru lanca (`ChainSource.expected`) predaje očekivani paket (ID s popisa) i domenu radnika (`evidenceDomainId` iz sastava, nikad iz zapisa), pa se i prva potvrda uspoređuje s njima, pa potvrda drugog paketa ili druge domene nije potvrda tog rada: alarm `receipt_segment_mismatch` za taj rad, ne pad noći. Isto vrijedi za nesklad koji je čitač lanca već našao (`receiptMismatch` u lancu).
- Rezultat je broj provjerenih radova (povratna vrijednost posla) i sažetak `{ day, checked, broken, gone, unverified, pendingSegments }`. Svaki prekid je jedan alarm `{ day, evidencePackageId, problem, at }`: zatvoreni kod i mjesto (odsječak, događaj, zatvoreni razlog ili ime polja potvrde) te neprozirni ID paketa, nikad odsječak, tekst, osoba ni ključ. `nightlyChainCheckLogSinks(log)` alarm piše kao zapis razine `error` `evidence.nightly_chain_check.alarm`, a sažetak kao `evidence.nightly_chain_check.pass` (razina `error` kad je ijedan rad prekinut ili neprovjeren).
- Posao ništa ne piše, pa traži probni prolaz (`mode: "dry-run"`, nije na `EXECUTE_ALLOWED`): `candidates` je sama provjera, `execute` isto. Paket koji je nestao od popisa (`not_found`, brisanje) broji se kao `gone`, ne kao prekid. Odsječci čija potvrda još čeka potpis broje se (`pendingSegments`), a provjerava ih termin dana u kojem je potvrda potpisana, jer ga port popisa tada ponovno navodi (zadnji odsječci pred ponoć, cijeli dan kad radnik potpisa zastane). Dan s odsječcima na čekanju je zapis razine `warn`.
- Ishod svakog rada neovisan je o drugima. Rad koji se ne može pročitati ne zaustavlja termin: petlja uvijek nastavlja na sljedeći. Prolaz svaki rad čita jednom, a nepročitani se čitaju u idućem buđenju izvođača (sat kasnije), bez ponovne provjere ostalih. Rad se čita najviše `MAX_NIGHTLY_READ_ATTEMPTS` (3) puta; kad pohrana njegove ustanove dokazano ne odgovara (`storage_not_answering`), najviše `MAX_NIGHTLY_OUTAGE_READ_ATTEMPTS` (72) puta. Ta se čitanja broje odvojeno i nijedan se broj ne vraća na nulu. Greška koja je u samom zapisu rada konačna je odmah. Rad koji ni tada nije pročitan ostaje „nije provjereno”: broji se samo u `unverified`, nikad u `checked` ni u `broken`, i ima jedan alarm `unreadable` čiji je `detail` s popisa `NIGHTLY_UNREADABLE_REASONS` (`database_source_failed`, `database_invalid_row`, `database_invalid_request`, `storage_unavailable`, `storage_not_answering`, `storage_object_invalid`, `too_large`, `malformed`, `read_failed`), nikad tekst greške baze ili pohrane. Termin s neprovjerenim radovima je zapis razine `error`.
- Termin ostaje otvoren i izvodi se ponovno, bez sažetka, dok ima radova koji se još čitaju (`chain_unavailable`) i kad pogreška nije vezana uz jedan rad. Zatvoren popis: ključevi (`keys_unavailable`), nedostupan popis (`works_unavailable`), neispravan odgovor popisa (`works_malformed`), više od 1 000 000 radova (`too_many_works`), termin koji nije ponoć (`day_invalid`) i prekinut signal (`aborted`). Ispad se dokazuje izravnom provjerom, nikad brojem radova: kad čitanje rada padne na bazi, posao pita popis, a kad padne na pohrani, čitač u radniku pohranu te ustanove pita za objekt koji ne može postojati. Odgovor „nema ga” znači da pohrana radi i da je greška u tom radu. Neuspjeh jednog termina ne zadržava iduće: izvođač pri svakom buđenju redom izvodi sve otvorene termine. Izvođač u radniku (`server/worker/nightly-chain-check`) zatvoreni kod čita iz `code` greške (`NightlyChainCheckError`). Provjera jednog rada koja baci iznimku je alarm tog rada (`check_threw`), a ostali radovi dana se i dalje provjeravaju. Alarm ili sažetak koji baci grešku ne poništava provjeru.

### Provjera po dijelovima (IP-17)

Radnik izvodi `nightlyPartCheckJob` (`part-pass.ts`, isto ime posla i isti termin). Rad bilo koje duljine provjerava se u dijelovima: dio počinje na spremljenom dokumentu i završava na 10.000 odsječaka ili 32 MiB, što prije dođe (veći pojedinačni odsječak je dio za sebe). U memoriji je najviše jedan dio, a prekid rada ponavlja najviše jedan.

- Dio provjerava `verifyEvidenceChainPart` (`../chain-verify`): početni tekst vrijedi samo ako mu se hash slaže s krajem odsječka prije dijela, a prvi odsječak i prva potvrda nastavljaju se na prethodne. Kad je dio provjeren, spremaju se njegov zapis i tekst od kojeg počinje sljedeći.
- Zapis o provjerenom dijelu nije dokaz, nego podsjetnik što noćas ne treba čitati. Ne vrijedi ako se ne slaže s lancem, ako je ključ opozvan ili ako se promijenila inačica provjere.
- Red: prvo ono što nije provjereno, najdulje čekanje prvo, po jedan dio svakog rada, pa dugačak rad ne zadržava ostale. Zatim dio već provjerenog, tako da je svaki rad u cijelosti ponovno pročitan iz pohrane barem jednom u sedam dana, i kad se u njega više ne piše.
- Ishodi ostaju odvojeni: prekid je `broken`, a nepročitani dio je „nije provjereno” sa zatvorenim razlogom (uz gornje još `start_unavailable`, `start_document_invalid` i `not_recorded`). Sažetak dodaje `checkedSegments`, `repeatedSegments`, `waitingParts` i `oldestWaitingMs`; dio koji čeka dulje od sedam dana je alarm `overdue`.
- Napredak je u bazi, pa se nakon ponovnog pokretanja radnika nastavlja od zadnjeg zapisanog dijela, a termin čiji je dan prošao zatvara se odmah.

`nightlyChainCheckJob` (cijeli lanac odjednom) ostaje izvezen, ali ga radnik više ne registrira.

## Tko ga zove

Sastavljač radnika (`server/http/worker-composition.ts`, SRV-DNEVNIK-WORKER-PRAVA): registrira posao po dijelovima s portovima `createNightlyPartReader` (`server/worker/nightly-chain-check`) nad `createWorkerChainPartStore` (`server/database/worker-nightly-chain`, migracija `20261229290000`) i pohranom ustanove, a izvodi ga radnik `nightly-chain-check` jednom dnevno.

## Koje podatke dira

Ništa izravno: čita i zapisuje samo kroz portove koje daje sastavljač. Provjera po dijelovima zapisuje provjerene dijelove i početne tekstove dijelova. Ne otvara rutu i ne traži prava.

## Otvoreno

Kapacitet noći (oko 5,4 milijuna odsječaka u šest sati) procjena je iz mjerenja jednog odsječka, nije izmjeren. Broj dijelova na čekanju i najdulje čekanje vide se u sažetku svake noći.

## Zatvoreni nalazi

Nalaz neovisnog pregleda `sigurnosni-nalazi#100` (pregled PR-a #1610) zatvoren je kodom: vezanje lanca uz paket s popisa i domenu radnika (`ChainSource.expected`, testovi u `tests/unit/evidence/nocna-provjera.test.ts`). Opis je privatan; potvrdu zatvaranja daje vlasnik ili sigurnosni prolaz.

## Što izvozi

`nightlyPartCheckJob`, `registerNightlyPartCheck`, `runNightlyPartCheck`, `nightlyPartCheckLogSinks`, `nightlyChainCheckJob`, `registerNightlyChainCheck`, `runNightlyChainCheck`, `nightlyCheckDay`, `nightlyChainCheckLogSinks`, `NightlyChainCheckError`, popis `NIGHTLY_UNREADABLE_REASONS`, konstante `NIGHTLY_CHAIN_CHECK_JOB`, `NIGHTLY_CHAIN_CHECK_EVERY_MS`, `NIGHTLY_CHAIN_CHECK_PAGE`, `MAX_NIGHTLY_CHAIN_CHECK_WORKS`, `MAX_NIGHTLY_READ_ATTEMPTS`, `MAX_NIGHTLY_OUTAGE_READ_ATTEMPTS`, `newNightlyProgress`, `NIGHTLY_CHAIN_ALARM_EVENT`, `NIGHTLY_CHAIN_PASS_EVENT` i tipove portova i rezultata.

## Što ne smije uvoziti

Kao područje `evidence`: `domain` (samo tipovi), `log` (samo tip) i susjedne mape `../chain-verify`, `../daily-root`. Ne imenuje mapu reda (`server/database/queue`): oblik definicije posla napisan je ovdje (`server/database/registry-boundary.test.ts`).

Testovi: `tests/unit/evidence/nocna-provjera-dijelovi.test.ts` (provjera po dijelovima), `tests/unit/evidence/nocna-provjera.test.ts` (namjerno pokvaren odsječak daje alarm, ispravan ne; isti odgovor kao CLI; posao kroz stvarni raspored) i `tests/unit/evidence/nocna-provjera-radnik.test.ts` (posao kako ga montira radnik, kroz adapter baze, čitač lanca i izvođača).

## Proračun pogreške provjere dijelova (R-166)

[Izračun](part-budget.ts) je pripremljen za jedan dovršeni noćni prolaz. Radnik ga još ne uključuje. Za primjenu treba odobriti cilj, opseg i postupak ponovne provjere. Cilj je obvezan ulaz izražen razlomkom uspješnih provjera. Vrijednosti u [testovima](part-budget.test.ts) vrijede samo za te primjere.

- Udio neuspjelih provjera iznosi `broken / checked`. U [provjeri dijela](part-pass.ts) prvi kvar uračuna taj dio u oba broja i zaustavlja daljnju provjeru tog rada. Broj uključuje i iznimku pri provjeri. Iz njega se ne može zaključiti da je sadržaj oštećen niti išta o studentu.
- Dopušteni udio iznosi 1 umanjeno za cilj. Brzina trošenja proračuna (`burnRate`) omjer je opaženog i dopuštenog udjela. Točno na cilju proračun nije premašen. Ako cilj ne dopušta pogrešku, omjer nije definiran i prvi neuspjeh prelazi proračun. Bez provjerenih dijelova nema mjerenja.
- Nepregledani radovi, odsječci koji čekaju potpis i donja granica broja dijelova na čekanju imaju različite jedinice. Svaki podatak ostaje zaseban. Granica čekanja temelji se na postojećih sedam dana. Provjera čitanja može ostati nedostupna i uz povoljan omjer.
- Razlog za stanku izvedenih činjenica odnosi se samo na paket iz otvorenog upozorenja unutar iste domene. Zbirna stopa ne ukida prikaz drugim radovima. Izostanak upozorenja ne potvrđuje ispravnost zapisa, ne dodjeljuje pravo čitanja i ne ukida već određenu stanku.
