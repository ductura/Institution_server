# server/database/teacher-submission-version

## Što radi

Adapter za nastavnikovo čitanje jedne predane verzije rada studenta, žive predaje ili ranije runde vraćene na doradu (SRV-PREDANO-7, Ductus#2071 c.7667436658). Jedna transakcija kroz postojeće RPC-e, bez novih prava: rad se najprije nađe prema oznaci iz zahtjeva ([work-ref](../work-ref/README.md)), zatim `app.teacher_work_get` odlučuje smije li pozivatelj čitati rad, `app.teacher_submission_history` daje predaje i povlačenja (verzija je predana i nepovučena revizija, runda je njezin pokušaj), `app.assignment_submissions` kaže je li to živa predaja, a `app.read_work_export` daje spremljeni tekst te revizije i upisuje redak u dnevnik pristupa (`replay`).

## Tko ga zove

`server/http/teacher-submission-versions`.

## Koje podatke dira

Samo čita; dnevnik pristupa piše postojeći RPC. Nema migracije za čitanje teksta.

## Što izvozi

`createTeacherSubmissionVersion`, `roundOf` i tipove ishoda. Tuđi rad, nepredana, povučena ili nepostojeća revizija i bez odnosa su isti `not_found` (C-23). Ako je predaja povučena između čitanja povijesti i teksta, `read_work_export` u istoj naredbi više ne kaže `submitted` i tekst se ne vraća.

## Što ne smije uvoziti

Upotrebljava javna sučelja područja iz [Karte servera](../../../docs/server-map.md).
