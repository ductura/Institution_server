# Otvaranje mentorstva, termini s pojedinostima i dogovoreni zadaci

SRV-MENTOR-1 (NF-6: MK-7, MK-3, MK-10, MK-5). RPC-i glavne baze iz migracije `20261216130000_mentorship_opening_consultations.sql`; identitet dolazi iz sesije vezane uz transakciju, a funkcije odlučuju tko smije (pristup iz odnosa, C-23).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- `app.open_mentorship`: nastavnik otvara mentorstvo studentu svoje ustanove (vrsta rada, neobavezna tema); student dobiva obavijest vrste `mentorship_opened`.
- `app.student_mentorships` i `institution.list_mentorship_notifications`: studentova otvorena mentorstva i njegove obavijesti o otvaranju. SRV-OBAV-ARHIVA-MENTOR: svaka obavijest nosi `archivedAt` i `snoozedUntil`, pročitane jednim pozivom `institution.notification_states` u istoj transakciji (`withStates` iz `../notifications/states.ts`, po ID-u obavijesti); greška tog čitanja je greška poslužitelja (503), nikad prazan popis.
- `institution.consultation_slot_details`, `request_consultation_slot_detail`, `close_consultation_slot`: termin s temom, pripremom (zapis o unosu, ne o autorstvu) i radnjama povlačenja, odbijanja i otkazivanja.
- `collaboration.list_consultation_tasks`, `add_consultation_task`, `mark_consultation_task`: dogovoreni zadaci zapisnika; upisuje ih i označava samo nastavnik rada, student čita; ništa se ne mijenja ni ne briše.
- `collaboration.list_consultation_task_student_marks` i `mark_consultation_task_by_student` (IDE-R19-SRV, migracija `20261231080000`): studentova vlastita oznaka dogovorenog zadatka, odvojena od mentorove, s vremenom i imenom. Upisuje je samo student rada, a čitaju obje strane; dok su imena zadatka skrivena, nastavnik je čita bez imena.

Pisanje vraća redak koji za upisani zapis daje odgovarajuće čitanje, u istoj transakciji.

Uz `requestKey` (ARH-S9b) zovu se `institution.request_consultation_slot_with_key` i `collaboration.add_consultation_task_with_key` (migracija `20261227391000`), po obrascu iz [server/database/README.md](../README.md), „Ključ zahtjeva”. Ponovljen zahtjev ne upisuje ništa; odgovor nosi termin ili zadatak prvog poziva kakav je sada.
