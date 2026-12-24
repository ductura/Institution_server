# server/database/work-ref

Priključak baze za oznaku rada i studenta (ARH-S8c-3b). Jedini put od id-a iz zahtjeva do rada ili studenta koji on imenuje, i natrag do id-a koji se piše u odgovor.

- `withWork`, `withWorks` (više radova, redom kojim su navedeni) i `withStudent` otvaraju jednu `withActor` transakciju i u njoj prvo razriješe id (`collaboration.resolve_work_ref`, `collaboration.resolve_student_ref`). Dok je zadatak ocjenjivan anonimno, nastavnik rad i studenta imenuje samo važećom oznakom; vlasnik rada uvijek stvarnim id-om.
- Razrješivač drži dijeljenu bravu zadatka do kraja transakcije, pa se stanje zadatka u njoj ne mijenja. Bravu čeka najviše 3 sekunde; istek je 55P03, a priključak ga prijavljuje kao `unavailable`.
- Pravo pristupa ne provjerava razrješivač, nego RPC koji slijedi u istoj transakciji. Id koji pozivatelju ništa ne imenuje daje isti odgovor kao nepoznat rad.
- Razriješeni id (`ResolvedWorkId`, `ResolvedStudentId`) vrijedi samo u svojoj transakciji i ne izlazi sa servera. U odgovor ide `shownId`. Druga transakcija razrješuje ponovno.
- Unutar `fn` ne otvara se druga transakcija, a tijek podataka i izvoz ne drže bravu dok šalju: razriješe u kratkoj transakciji prije slanja.
- Oznake uključuje jedan prekidač u bazi, `collaboration.work_refs_use_labels()`; uključen je od migracije 20261227475000, kad oznakom govore sve rute. Kad bi se isključio, id iz zahtjeva i id za odgovor bili bi stvarni id i ne bi se držala nikakva brava.
- `shownWorkIds` (radovi) i `shownStudentIds` (studenti jednog zadatka) daju id-ove za odgovor samo za ono što je pročitao upit servera, nikad za id-ove iz zahtjeva. Ono čega nema u mapi izostavlja se iz odgovora.
- `namesWithheld` kaže ne kazuju li se pozivatelju imena u zadatku. Priključak čiji bi odgovor sam po sebi imenovao autora tada odgovara `not_found`.
- `workNamesWithheld` isto kaže za jedan rad: tada odgovor izostavlja, primjerice, ime učitane datoteke.

## Rute s više transakcija

Razriješeni id ne prelazi iz jedne transakcije u drugu. Ruta koja ih otvara više prosljeđuje dalje id iz zahtjeva, a svaka ga transakcija razrješuje ponovno. Ako se stanje zadatka između njih promijenilo, kasnija transakcija odgovara kao za nepoznat rad. Popis je pregledan ručno prije prebacivanja ruta (`server/http`, osim gdje piše drukčije):

| Oblik                                                   | Rute                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Radnja, pa zapis o radnji nastavnika (`recordTeaching`) | `work-rubric`, `teacher-working-criteria`, `return-for-revision`, `deadline-extensions`, `late-submission`                                                                                                                                                                        |
| Radnja, pa samo produljenje sesije; id rada se ne nosi  | `recordActivity` i `touch` u ostalim rutama                                                                                                                                                                                                                                       |
| Dva čitanja istog rada                                  | `receipt-pdf`, `teacher-submissions-bulk`, `process-summary`, `work-plan`, `review-flags`, `autotyper-flag`, `work-export`, `work-export-slides`, `export`, `comments` (usporedba), `evidence-replay`, `work-compare`, `server/evidence/versions`                                 |
| Provjera, pa upis                                       | `import`, `import/milestone-versions`, `cloud-import`, `attachments`, `research-attachments`, `work-drawings`, `voice-comments`, `teacher-private-notes`, `teacher-studio`, `studio-exchange`, `studio-assessment`, `revision-plan-marks`, `event-disputes`, `event-explanations` |
| Početak, vanjski poziv, završetak                       | `assistant` i njegovi podatci o imenima, `lti13`, `gdocs`, `server/downloads/merlin/packages`                                                                                                                                                                                     |
| Tijek podataka ili izvoz                                | `live`, `server/evidence/evidence-export`, ZIP u `teacher-submissions-bulk`                                                                                                                                                                                                       |

Izvan `withActor` radi samo `worker/push`.
