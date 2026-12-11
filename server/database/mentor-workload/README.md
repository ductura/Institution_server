# Čitanje opterećenja mentora

`createMentorWorkloadReader` (SRV-MENTOR-OPTEREC) jednim upitom zove `app.institution_mentor_workload()` (migracija `20261222190000_mentor_workload.sql`) i vraća jednu JSON vrijednost, pa i ustanova bez mentora ima trenutak čitanja. `WITH ORDINALITY` čuva redoslijed funkcije (prezime, ime, id). Baza odlučuje tko čita (`ZD401` → `unauthenticated`, `ZD403` → `forbidden`) i broji; oblik provjerava `parseMentorWorkload` iz `server/domain/mentor-workload`, a odgovor koji nije cijel čitač baca. Što se broji: `docs/contracts/institution-mentor-workload-v1.md`.
