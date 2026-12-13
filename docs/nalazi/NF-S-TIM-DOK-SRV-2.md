# NF-S-TIM-DOK-SRV-2: nalazi pregleda (samo ID)

Zadatak NF-S-TIM-DOK-SRV-2 (`nf-s-tim-dok-srv-2`, zajednički dokument tima, korak 2), koordinacija Ductus#2071, PR ductura/Institution_server#1592.

Pojedinosti sigurnosnih nalaza nisu u javnom repou; vode se u privatnom registru (`ductura/sigurnosni-nalazi`), kojem sesija u oblaku nema pristup. Ovdje su samo ID, mjesto koje je pregled naveo i stanje. Nijedan redak ne opisuje sadržaj nalaza.

## Stanje

| Nalaz                | Mjesto (iz pregleda)                                                                        | Stanje                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| sigurnosni-nalazi#97 | `db/main/migrations/20261223380000_team_document_evidence.sql` (pregled na headu `65d0727`) | popravak u migraciji i pgTAP `348` (nastavak wnfs-tim-dok-srv-2v2); konačno zatvaranje potvrđuje vlasnik ili sigurnosni prolaz |
| sigurnosni-nalazi#98 | isto (ponovni pregled na headu `2bf0332`)                                                   | isto kao #97                                                                                                                   |
