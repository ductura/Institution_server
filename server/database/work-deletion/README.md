# Koš nacrta i zahtjevi za brisanje rada

`createWorkDeletion` poziva RPC-ove migracije `20261226380000`: `app.trash_draft`, `app.restore_draft`, `app.trashed_drafts`, `app.request_work_deletion`, `app.my_work_deletion_requests`, `app.pending_work_deletions`, `app.approve_work_deletion` i `app.reject_work_deletion`. Ovlast provjerava baza; adapter prevodi njezine ishode i kodove (`ZD401`, `ZD403`, `ZD422`) u stanja i provjerava oblik redaka, a odgovor izvan ugovora je `unavailable`. Popisi studenta u istoj naredbi čitaju i `app.current_actor()`, da se mrtva sesija razlikuje od praznog popisa.
