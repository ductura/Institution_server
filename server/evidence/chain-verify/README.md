# server/evidence/chain-verify

Provjera lanca evidencije jednog rada, zajednička provjeri bez mreže (`scripts/evidence-verify --chain`, DAN-1563) i noćnoj provjeri (`../nightly-check`, SRV-DNEVNIK-NOCNA-PROVJERA). Kod je premješten iz `scripts/evidence-verify/chain.ts` bez promjene ponašanja, pa CLI i posao zovu istu funkciju.

## Što radi

`verifyEvidenceChainSource(source, replayers)` redom, i staje na prvom prekidu: `verifyEvidenceChainLinkV2` (JCS, hash, prethodnik, isti dokument), glava i nijedan prekid u brojevima događaja ni hashu dokumenta; za svaki odsječak jedna potpisana potvrda v2 (`verifySignedEvidenceReceiptV2` pouzdanim ključevima) i usporedba njezinih polja s odsječkom; `findEvidenceStartBreakV2` i `replayEvidenceSegmentsV2` od početnog dokumenta s poslužiteljskim replayerom koraka (B-12). Rezultat je sažetak (broj odsječaka i potvrda, glava, oznake ključeva, format, hash završnog dokumenta) i otisci potvrda za Merkle korak CLI-ja, ili zatvoreni kod (`ChainVerifyProblem`, `ChainReadProblem`) s mjestom (`ChainBreak`: odsječak, događaj, razlog ili ime polja potvrde). Ulazne vrijednosti nikad ne izlaze. Pozivatelj koji zna koji je paket tražio i domenu koju služi (noćni posao) stavlja ih u izvor kao `expected` (`ChainSource.expected`): tada svaka potvrda, i prva, mora navesti taj paket i tu domenu, inače `receipt_segment_mismatch` s poljem `evidencePackageId` ili `evidenceDomainId` (SRV-DNEVNIK-WORKER-PRAVA). Bez njega (CLI) prva potvrda određuje paket i domenu za ostale, kao dosad.

Izvor (`ChainSource`) daje odsječke, glavu i ključeve odmah, a potvrde i početni dokument tek kad ih provjera traži, pa CLI ne čita datoteku nakon prvog prekida.

`verifyEvidenceChainInParts(source, replayers)` ista je provjera kad odsječci stižu u dijelovima (`ChainPartsSource`): u memoriji je najviše jedan dio, sljedeći se traži tek kad je prethodni provjeren, a `verifyEvidenceChainSource` je isto s jednim dijelom. Ishod ne ovisi o tome gdje su dijelovi odrezani. Zato prekid u jednom dijelu ne završava provjeru: kasniji dijelovi provjeravaju se još samo za korake koji su prije koraka tog prekida, jer bi njih prolaz u jednom komadu našao prvi. Provjeru odmah završava samo prekid u vezi odsječaka.

`verifyEvidenceChainPart(source, replayers, verifyReceipt?)` provjerava jedan dio lanca zasebno (IP-17): izvor uz odsječke daje spremljeni dokument s početka dijela te hash i potvrdu odsječka prije njega. Dokument vrijedi samo ako mu se hash slaže s krajem tog odsječka. Unutar dijela provjere su iste kao gore. Rezultat nosi i završni dokument i otisak zadnje potvrde, od kojih počinje sljedeći dio. Rad je provjeren tek kad su provjereni svi dijelovi od revizije 0 do glave, bez praznine.

## Tko ga zove

`scripts/evidence-verify/chain.ts` i `server/evidence/nightly-check`.

## Koje podatke dira

Nikakve: radi nad bajtovima koje mu preda pozivatelj.

## Što izvozi

`verifyEvidenceChainSource`, `verifyEvidenceChainInParts`, `verifyEvidenceChainPart`, `chainStepReplayers` i tipove `ChainSource`, `ChainPartsSource`, `ChainRead`, `ChainReadProblem`, `ChainVerifyProblem`, `ChainVerifyResult`, `ChainVerifySummary`, `ChainBreak`, `ChainStepReplayers`.

## Što ne smije uvoziti

Kao područje `evidence`: `domain`, a iz `external/storage` samo tipove. Replayere koraka (`createEditStepsV1Replayer`, `createEditStepsV1OnV2Replayer`, `createEditStepsV3Replayer`, `createEditStepsV4Replayer`) predaje pozivatelj kroz `chainStepReplayers`; CLI ih veže u `SERVER_CHAIN_REPLAYERS`. Rad prezentacije (`ductus-slide-steps-v1`) i tablice (`ductus-sheet-steps-v1`) čita vlastitim replayerima područja (`../slides`, `../sheet`, isti kao provjera commita i presuda predaje), od njihove revizije 0 (SRV-DNEVNIK-WORKER-PRAVA, pregled #1612 t. 2), pa ni CLI ni noćna provjera takav rad ne prijavljuju kao `unsupported_format`.
