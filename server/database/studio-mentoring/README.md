# server/database/studio-mentoring

Priključak baze za mentorstvo (STUDIO-13-SRV, paket „Ductura Studio 60”, funkcije 20, 25, 39, 40 i 42). Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration` (migracija `20261225200000`).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- **20 Priprema za pregled** (`read_work_prep`, `act_in_work_prep`): nastavnik rada planira (do 10 stavki), traži dodatnu vježbu ili potvrđuje spremnost; student rada može odgovoriti osvrtom. Krugovi kao kod obrane uživo (10 krugova, 30 koraka; zadnji korak samo za potvrdu).
- **25 Dva mentora** (`read_two_mentors`, `act_in_two_mentors`): samo nastavnici rada, student nema pristup. Jedan nastavnik predlaže (tekst i neobvezno tekstno sidro), DRUGI vraća s napomenom ili potvrđuje dogovor, predlagatelj dorađuje nakon vraćanja. Do 20 prijedloga rada i 50 vraćanja prijedloga. Čitanje daje samo `own` i redni broj mentora, nikad ime ni vrijeme. Završna uputa studentu ide kroz komentare.
- **40 Perspektive čitanja** (`list_reading_notes`, `add_reading_note`, `set_reading_note_visibility`, `withdraw_reading_note`): bilješka nastavnika uz odlomak s aspektom (methodology, argument, structure, literature); `private` čita samo autor, `shared` nastavnici rada i student. Samo autor mijenja vidljivost ili povlači bilješku. Do 200 bilješki po radu.
- **42 Praćenje dogovora** (`list_work_agreements`, `create_work_agreement`, `update_work_agreement`, `complete_work_agreement`): dogovoreni zadatak sa sidrom prije i (kad je dorađeno) poslije, stanja `open`, `done`, `dropped`; nastavnik stvara i mijenja, student označava `done`. Redovi s revizijom: zastarjela kartica je `conflict`. Do 50 dogovora po radu.
- **39 Uputa za grupu** (`list_group_guides_teacher`, `publish_group_guide`, `withdraw_group_guide`, `list_group_guides_student`, `mark_group_guide_step`): vezano uz zadatak, ne uz rad. Nastavnik zadatka objavljuje i povlači (naziv grupe bez adrese i brojeva osoba, do 20 koraka, do 100 uputa po zadatku), student zadatka čita objavljene i označava korake. Oznake su privatne studenta: nijedan poziv nastavnika ih ne čita, ni zbrojene.
- Tko nema odnos s radom ili zadatkom, nepoznat rad i druga ustanova dobivaju isti `not_found` (C-23). Korak izvan reda, zastarjela revizija i stanje koje ne dopušta promjenu su `conflict` i ništa ne mijenjaju.
- Odgovor je zatvoren status, nikad poruka ni SQLSTATE baze. Redak neočekivanog oblika je `unavailable`.
- Ništa ne dira dokument, hash lanac ni dnevnik pristupa i ništa ne računa ocjenu. Tablice rada odlaze s radom (`delete_work_prep`, `delete_two_mentors`, `delete_reading_notes`, `delete_work_agreements` i `purge_orphan_work_data`, samo uloga zadržavanja). Upute za grupu i oznake nisu vezane uz rad pa ih to ne briše.

Testovi: `studio-mentoring.test.ts` (SQL, parametri, mapiranje redaka i zatvoreni statusi nad skriptiranom transakcijom); pravila same baze su pgTAP `db/main/tests/403-studio-mentoring.sql`.
