# server/database/work-revision-due

Luka za čitanje roka dorade rada (F4-NAS-R16-SRV, NAS-R16): jedan RPC `app.read_work_revision_due` (migracija 20261220340000). Vraća rok otvorenog vraćanja na doradu (`evidence.submission_return.revision_due_at`) dok student nije ponovno predao. Čita student vlasnik i nastavnik zadatka; svi ostali dobivaju `not_found`. Ništa se ne piše; komentar vraćanja se ne čita.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.
