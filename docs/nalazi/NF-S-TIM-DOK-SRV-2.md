# NF-S-TIM-DOK-SRV-2: nalazi pregleda (samo ID)

Zadatak NF-S-TIM-DOK-SRV-2 (`nf-s-tim-dok-srv-2`, zajednički dokument tima, korak 2), koordinacija Ductus#2071, PR ductura/Institution_server#1592.

Pojedinosti sigurnosnih nalaza nisu u javnom repou; vode se u privatnom registru (`ductura/sigurnosni-nalazi`), kojem sesija u oblaku nema pristup. Ovdje su samo ID, mjesto koje je pregled naveo i stanje. Nijedan redak ne opisuje sadržaj nalaza.

## Stanje

| Nalaz                | Mjesto (iz pregleda na headu `65d0727`)                                                      | Stanje                                                                                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| sigurnosni-nalazi#97 | `db/main/migrations/20261223350000_team_document_evidence.sql:815` (`app.open_student_work`) | čeka potvrdu; opis je privatan. Promjena prema napomeni pregleda (pgTAP slučaj predaje u `348-team-document-evidence.sql`) je u ovom PR-u; zatvaranje potvrđuje vlasnik ili sigurnosni prolaz |
| sigurnosni-nalazi#98 | uz #97 (pregled na headu `2bf0332`)                                                          | čeka potvrdu; isto kao #97                                                                                                                                                                    |
