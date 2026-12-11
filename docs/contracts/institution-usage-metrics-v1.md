# Mjerenje korištenja pilota: podaci koji se broje (v1)

Zadatak PIL-KORISTENJE-SRV, odluka vlasnika 11. 12. 2026. (Ductus#2064, nalog c.7621833759). Ruta `GET /api/v1/institution/usage-metrics` (`institution.usage-metrics.get`), migracija [`20261222150000_usage_metrics.sql`](../../db/main/migrations/20261222150000_usage_metrics.sql), pgTAP [`339-usage-metrics.sql`](../../db/main/tests/339-usage-metrics.sql).

Dokument opisuje što se broji, iz kojih postojećih podataka, tko to vidi i što se nikad ne broji. Nije pravno mišljenje ni dio DPIA; služi kao ulaz za službenika za zaštitu podataka.

## 1. Što već postoji i na čemu se gradi

- **Mjerila pilota za operatera** (`ops.pilot-metrics.get`, SRV-1906, P-D6): tehnički zbrojevi cijelog poslužitelja (predaje, potvrde, prijave problema, trajanja). Ova ruta od njih preuzima isti prag najmanje skupine (5), isto zaokruživanje nadolje na višekratnik 5 i isti presjek na početku tekućeg dana (Zagreb). Operaterska ruta se ne mijenja.
- **Žive sesije** (`institution.sessions-live.get`, SRV-OP-SESIJE-UZIVO): ista provjera administratora ustanove (`identity.live_sessions_admin_scope`) i isti redoslijed uloga.
- **Postojeća evidencija** (sesije, započeti radovi, revizije, predaje, dnevnik pristupa, komentari, zahtjevi za doradu, objave procjene, ocjene) jedini je izvor. Nijedna tablica ni stupac se ne dodaju, ništa se ne bilježi dodatno, nema zbirnih tablica: brojevi se računaju pri čitanju.

## 2. Što se broji

### 2.1 Aktivni računi po danu i ulozi

Za svaki od 28 punih dana prije presjeka i za svaku od šest uloga: broj različitih računa ustanove koji su taj dan bili aktivni.

- **Aktivan dan:** račun ima sesiju (`identity.session`) izdanu prije kraja dana i zadnje viđenu nakon njegova početka. Sesija preko ponoći broji se u oba dana. Račun s više sesija u danu broji se jednom.
- **Uloga:** jedna po računu, ona koju račun ima u trenutku čitanja, prvim pravilom koje vrijedi: administrator ustanove, mrežni inženjer, mentor, nastavnik, student, bez uloge (isto kao u živim sesijama).
- **Zašto 28 dana:** završene sesije brišu se 30 dana nakon kraja (`20261207100000_purge_ended_sessions.sql`), pa je svaki dan u prozoru još cijel. Dulja povijest tražila bi zbirnu tablicu (vidi §6).

### 2.2 Tok studenta

Broji se od početka do presjeka, po studentu (račun čija je uloga student):

1. `signed_in`: račun postoji (nastaje pri prvoj prijavi preko AAI@EduHr);
2. `opened_assignment`: student je započeo barem jedan rad (`evidence.project`);
3. `writing`: student je spremio barem jednu reviziju nakon prve (`evidence.document_revision`, revizija > 0, autor student);
4. `submitted`: zabilježena je barem jedna predaja (`evidence.submission`).

### 2.3 Tok nastavnika

Broji se od početka do presjeka, po predanom radu (student i zadatak s predajom):

1. `submitted`: rad je predan;
2. `reviewed`: nastavnik je rad otvorio (`audit.access_log`) ili ga označio pregledanim (`collaboration.work_review`);
3. `feedback`: postoji objavljen komentar nastavnika (`collaboration.comment`, nacrti se ne broje), zahtjev za doradu (`collaboration.revision_request`) ili objavljena procjena (`collaboration.assessment_publication`);
4. `graded`: zabilježena je ocjena (`collaboration.work_grade`).

### 2.4 Gdje tok staje

Svaki korak broji samo jedinice koje su prošle i sve prethodne korake, pa broj duž toka nikad ne raste. `stoppedAfter` je broj jedinica koje su došle do koraka, a nisu do sljedećeg; za zadnji korak je `null`.

## 3. Zaštita pojedinca

- **Bez identifikatora:** odgovor nema račun, ime, e-poštu, OIB, kolegij, zadatak, rad ni tekst. Funkcije za aplikaciju vraćaju samo dan, ulogu, naziv koraka i brojeve (pgTAP provjerava nazive stupaca).
- **Prag najmanje skupine:** broj od 1 do 4 je `null`; 0 ostaje 0.
- **Zaokruživanje:** prikazani broj zaokružuje se nadolje na višekratnik 5, pa se iz razlike dvaju brojeva ili dvaju dana ne dobiva točan mali broj.
- **Presjek:** sve završava na početku tekućeg dana (Zagreb), pa ponovljeno čitanje tijekom dana ne otkriva pojedini događaj.
- **Bez praćenja pojedinca:** ništa se ne bilježi po osobi za potrebe mjerenja; nema kolačića, vanjskih analitičkih servisa ni skripti.
- Unutarnje pomoćne funkcije (`identity.usage_*`, `app.usage_evidence_works`) vide redove po osobi samo unutar baze, privatne su vlasniku i aplikacija ih ne može pozvati.

## 4. Tko čita

Samo potvrđeni administrator ustanove, i to samo svoju ustanovu: ustanova dolazi iz sesije, nikad iz zahtjeva. Svaki drugi račun (nastavnik, mentor, student, mrežni inženjer) dobiva 403, bez sesije 401. Provjeru radi baza (`ZD401`, `ZD403`); matrica pristupa (`030-institution-access-matrix.sql`) i test `339-usage-metrics.sql` provjeravaju i da administrator druge ustanove ne vidi ništa iz tuđe.

## 5. Čuvanje

Ništa novo se ne čuva. Brojevi se računaju iz podataka koji se ionako čuvaju po svojim pravilima; kad se izvorni podatak obriše (npr. sesija nakon 30 dana), nestaje i iz brojanja.

## 6. Otvoreno

- Povijest aktivnih računa dulja od 28 dana tražila bi zbirnu tablicu bez identifikatora koju puni posao čišćenja sesija prije brisanja; nije dio ovog koraka.
- Uloga je sadašnja, ne povijesna: račun koji je u međuvremenu postao nastavnik broji se kao nastavnik i za ranije dane.
- Povučena ili vraćena predaja i dalje se broji kao predaja.
- Prikaz u sučelju administratora (WEB) je zaseban zadatak.
