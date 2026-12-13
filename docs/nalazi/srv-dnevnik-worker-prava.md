# SRV-DNEVNIK-WORKER-PRAVA: nalazi neovisnog pregleda samo s ID-em

Pregledi PR-a #1612 (presude na Ductus#2071 c.7666398199 i c.7666654552, t. 1) upućuju na nalaze koji su zapisani samo u privatnom repozitoriju sigurnosnih nalaza. Opis nije dostupan oblaku, pa se ovdje ne nagađa i ne prepisuje.

| ID                      | Mjesto koje pregled navodi                                                                                          | Stanje                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `sigurnosni-nalazi#102` | `server/worker/nightly-chain-check/chain-reader.ts`, `server/database/worker-nightly-chain/worker-nightly-chain.ts` | `riješeno` (commit niže) |
| `sigurnosni-nalazi#103` | `server/worker/nightly-chain-check/chain-reader.ts`, `server/database/worker-nightly-chain/worker-nightly-chain.ts` | `riješeno` (commit niže) |

Oba je zatvorio commit „fix: bind every receipt of the nightly chain to the asked package and the worker's domain” na grani PR-a #1612, po dopuni orkestratora (Ductus#2071, odgovor na PITANJE c.7669255200). Potvrdu zatvaranja daje vlasnik ili sigurnosni prolaz. Povezani nalazi pregleda PR-a #1610 (`sigurnosni-nalazi#100`, `#101`) vode se u `server/evidence/nightly-check/README.md`.
