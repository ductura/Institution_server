# deadline-window

Port za prozor nakon roka (OC-308): jednak za sve na zadatku, objavljen unaprijed. Predaja unutar prozora nije zakašnjela, ni kad kasna predaja nije dopuštena.

- `set` piše nastavnik zadatka (`institution.set_assignment_deadline_window`), od 1 do 336 sati ili `null`. Dok zadatak nije otvoren mijenja se slobodno, poslije se samo daje ili produljuje, a nakon roka za sve više ne: svaka druga promjena je `conflict`. Isti prozor ponovno ne mijenja ništa.
- `read` čita student zadatka (`app.my_assignment_deadline_window`) s rokom koji vrijedi za njega, pa i produljenim ili timskim. `readAsTeacher` čita nastavnik zadatka s rokom za sve. Svi ostali dobivaju `not_found`, kao i za zadatak koji ne postoji (C-23).
- Predaja kao `due_at` pamti kraj prozora, pa se kasna predaja računa od njega. Ostali zasloni i dalje prikazuju sam rok.
- Predani rad može se povući samo do samog roka, pa se rad predan u prozoru ne može povući.
- Kopija zadatka ne prenosi prozor.

Pristup, granice i predaju provjerava `db/main/tests/604-deadline-window.sql`, a rute s portom `server/http/deadline-window/deadline-window.pg.integration.test.ts`.
