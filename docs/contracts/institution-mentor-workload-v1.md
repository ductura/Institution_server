# Opterećenje mentora: podaci koji se broje (v1)

Zadatak SRV-MENTOR-OPTEREC, odluka vlasnika 11. 12. 2026. (Graditelj na Ductus#2071, c.7627669847; nalog c.7628078878). Ruta `GET /api/v1/institution/mentor-workload` (`institution.mentor-workload.get`), migracija [`20261222210000_mentor_workload.sql`](../../db/main/migrations/20261222210000_mentor_workload.sql), pgTAP [`342-mentor-workload.sql`](../../db/main/tests/342-mentor-workload.sql).

Dokument opisuje što se broji, iz kojih postojećih podataka, tko to vidi i što se nikad ne vraća. Nije pravno mišljenje ni dio DPIA.

## 1. Na čemu se gradi

- **Mentorstvo** (`institution.mentorship`): mentor, student, vrsta rada, početak i kraj. Mentorstvo potvrđuje administrator ustanove, pa on ionako zna tko koga mentorira.
- **Zadatak mentorstva** (`institution.assignment.mentorship_id`), **predaja** (`evidence.submission`, povlačenje `evidence.submission_withdrawal`) i **oznaka pregleda** (`collaboration.work_review`, N-05).
- **Provjera administratora** iz živih sesija (`identity.live_sessions_admin_scope`).
- Nijedna tablica ni stupac se ne dodaju; brojevi se računaju pri čitanju.

## 2. Što se broji

Po jedan redak za svakog **mentora** ustanove: svaki račun s potvrđenom, neopozvanom ulogom nastavnika (oni koji smiju postati mentori) i svaki račun s otvorenim mentorstvom (i onaj kojem je uloga nastavnika u međuvremenu prestala, jer i dalje nosi studente).

- `mentees`: broj različitih studenata u mentorovim otvorenim mentorstvima (`ended_at` je prazan). Student s dva otvorena mentorstva kod istog mentora broji se jednom.
- `awaitingReview`: broj živih predaja (zabilježena predaja koja nije povučena; najviše jedna po studentu i zadatku) zadataka tih otvorenih mentorstava, od mentoriranog studenta, čiju predanu verziju mentor nije označio pregledanom (oznaka na toj ili kasnijoj verziji). Isto pravilo kao redci pregleda u `institution.upcoming_deadlines`. Oznaka drugog nastavnika ne vrijedi.
- `name`: dva atributa AAI@EduHr (`identity.person_name`), `null` ako ih pružatelj nije dao.
- `asOf`: trenutak brojanja.

Redoslijed je po prezimenu, imenu i id-u (bez imena na kraju), nikad po brojevima: popis nikoga ne rangira.

## 3. Što se nikad ne vraća

- Nijedan student, zadatak, rad, predaja ni tekst; funkcija za aplikaciju vraća samo stupce `as_of`, `mentor_id`, `given_name`, `family_name`, `mentees`, `awaiting_review` (pgTAP provjerava nazive).
- Brojevi su točni, ne zamagljuju se: opisuju mentorov vlastiti posao, ne imenuju studenta, a administrator mentorstva ionako potvrđuje.
- Pomoćne funkcije (`identity.mentor_workload_rows`, `app.mentor_workload_submissions`) vide redove po osobi samo unutar baze, privatne su vlasniku i aplikacija ih ne može pozvati.

## 4. Tko čita

Samo potvrđeni administrator ustanove, i to samo svoju ustanovu: ustanova dolazi iz sesije, nikad iz zahtjeva. Svaki drugi račun (nastavnik, mentor, student, mrežni inženjer) dobiva 403, bez sesije 401. Provjeru radi baza (`ZD401`, `ZD403`); matrica pristupa (`030-institution-access-matrix.sql`) i test `342-mentor-workload.sql` provjeravaju i da administrator druge ustanove ne vidi ništa iz tuđe.

## 5. Čuvanje

Ništa novo se ne čuva.

## 6. Otvoreno

- **Katedra:** zadatak traži prikaz i za katedru, ali model nema katedru ni ulogu pročelnika (`department` je svugdje `null`). Prikaz po katedri traži novu odluku o modelu i pravima; dotad čita samo administrator ustanove.
- Rad koji čeka pregled ne razlikuje dob predaje (koliko dugo čeka); proširenje je aditivno polje.
- Prikaz u sučelju administratora je zaseban zadatak (WEB-MENTOR-OPTEREC).
