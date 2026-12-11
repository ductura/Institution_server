# server/domain/mentor-workload

Opterećenje mentora za administratora ustanove (SRV-MENTOR-OPTEREC, vlasnik 11. 12. 2026., Ductus#2071). Broji baza (`app.institution_mentor_workload`, migracija `20261222210000_mentor_workload.sql`); ovaj modul samo prihvaća njezin odgovor ako je cijel.

- `parseMentorWorkload(value)`: objekt `{ asOf, mentors }` iz baze postaje `{ asOf: Date, mentors }` ili `null`. Odbija: trenutak koji se ne može pročitati, redak s drugim trenutkom, ključ koji nedostaje ili je višak, id koji nije UUID malim slovima, broj koji nije nenegativan cijeli broj, rad koji čeka mentora bez mentoranda, pola imena, istog mentora dvaput i više od `MENTOR_WORKLOAD_LIMIT` redaka. `mentors: null` (nijedan mentor) je prazan popis.
- Redoslijed ostaje bazin (prezime, ime, id), nikad po brojevima: popis nikoga ne rangira.
- Nijedno polje ne nosi studenta, zadatak, rad ni tekst.
