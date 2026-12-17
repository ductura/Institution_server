# Zbirna izvješća ustanove u CSV-u (v1)

Zadatak SRV-IZVJESCA-USTANOVE-CSV, odluke vlasnika 12. 12. 2026. (analiza Ductura Studio, „CSV da”) i 13. 12. 2026. (Studio II: filtri tjedan i studijski program, izvoz ukupnih zbrojeva); nalog Ductus#2071, c.7668250882. Ruta `GET /api/v1/institution/reports/export` (`institution.reports-export.get`), migracija [`20261223580000_institution_reports_csv.sql`](../../db/main/migrations/20261223580000_institution_reports_csv.sql), pgTAP [`362-institution-reports-csv.sql`](../../db/main/tests/362-institution-reports-csv.sql) i retci u [`030-institution-access-matrix.sql`](../../db/main/tests/030-institution-access-matrix.sql).

Dokument opisuje što izvješća broje, iz kojih postojećih podataka, tko ih smije izvesti, kako se štiti pojedinac i što se bilježi. Nije pravno mišljenje ni dio DPIA; služi kao ulaz za službenika za zaštitu podataka.

## 1. Na čemu se gradi

- **Mjerenje korištenja pilota** ([institution-usage-metrics-v1](institution-usage-metrics-v1.md)): ista provjera administratora (`identity.live_sessions_admin_scope`), isti redoslijed uloga (`identity.usage_account_role`), isto zamagljivanje (`identity.usage_blur`: 0 ostaje 0, 1 do 4 je prazno, ostalo nadolje na višekratnik 5).
- **Opterećenje mentora** ([institution-mentor-workload-v1](institution-mentor-workload-v1.md)): ista otvorena mentorstva i isto pravilo za rad koji čeka mentorov pregled (`app.mentor_workload_submissions`, `collaboration.work_review`). Ime mentora se u CSV-u ne izvozi.
- **Studijski program** je razina studija koju ustanova daje (AAI@EduHr atribut ili ISVU, `identity.student_study_status`, SRV-MENTOR-PRAVO): `undergraduate`, `graduate`, `integrated`, a bez retka `unknown`. Finijeg programa u modelu nema.
- **Postojeća evidencija** (započeti radovi `evidence.project`, revizije `evidence.document_revision`, predaje `evidence.submission`) jedini je izvor brojeva. Brojevi se računaju pri izvozu; jedina nova tablica je zapis izvoza (§5).

## 2. Izvješća

Upit: `report` (obavezno), `format=csv` (obavezno), `week` i `programme` (neobavezno). Svaki ponovljeni ili nepoznati parametar ili vrijednost izvan granica daje 422 i ništa se ne čita ni bilježi.

- **`week`**: ISO tjedan `YYYY-Www` (ponedjeljak 00:00 do ponedjeljka 00:00, Europe/Zagreb) koji je završio prije početka tekućeg tjedna. Tekući ili budući tjedan, `W00`, `W54` ili drugi oblik daju 422.
- **`programme`**: jedan od četiri programa iz §1. `all` nije filtar.

### 2.1 `activity`: aktivnost po tjednu i programu

Po jedan redak za svaki tjedan i program. Bez `week` 52 puna tjedna prije tekućeg, redom po tjednu; bez `programme` svi programi.

| Stupac      | Značenje                                                                         |
| ----------- | -------------------------------------------------------------------------------- |
| `week`      | ISO tjedan                                                                       |
| `programme` | program                                                                          |
| `students`  | studenti programa: računi čija je uloga sada student, nastali prije kraja tjedna |
| `started`   | koliko ih je u tom tjednu započelo rad                                           |
| `writing`   | koliko ih je u tom tjednu spremilo reviziju nakon prve (revizija > 0)            |
| `submitted` | koliko ih je u tom tjednu zabilježilo predaju                                    |

Broji se po studentu, ne po događaju: student s tri predaje u tjednu broji se jednom. Broj revizija, njihov razmak ni trajanje se ne čitaju.

### 2.2 `totals`: ukupni zbrojevi

Isti stupci, jedan redak: za ustanovu ili jedan program, za jedan tjedan ili za cijelo vrijeme prije početka tekućeg tjedna. Bez filtra ćelija `week` ili `programme` glasi `all`. Svaki student broji se jednom i preko više tjedana.

### 2.3 `mentor-workload`: opterećenje mentora po programu

Po jedan redak za program mentoriranih studenata i, bez filtra programa, zadnji redak `all` za sve njih. Ne prima `week` (stanje je sadašnje).

| Stupac           | Značenje                                                                    |
| ---------------- | --------------------------------------------------------------------------- |
| `programme`      | program mentoriranih studenata ili `all`                                    |
| `mentors`        | mentori s barem jednim otvorenim mentorstvom tog programa                   |
| `mentees`        | različiti studenti u tim otvorenim mentorstvima                             |
| `awaitingReview` | žive predaje zadataka tih mentorstava koje mentor nije označio pregledanima |

### 2.4 Datoteka

`text/csv; charset=utf-8`, RFC 4180, CRLF, UTF-8 BOM, `;` kao razdjelnik; prvi redak su nazivi stupaca. Prazna ćelija je broj od 1 do 4 (§3). Ćelija koju bi tablični program pročitao kao formulu dobiva apostrof (isto kao drugi izvozi). `Content-Disposition` imenuje datoteku `izvjesce-aktivnost-`, `izvjesce-ukupno-` ili `izvjesce-mentori-` i dan izvoza (UTC). `Cache-Control: private, no-store`.

## 3. Zaštita pojedinca

- **Bez identifikatora:** nijedan redak nema račun, ime, e-poštu, OIB, kolegij, zadatak, rad ni tekst. Funkcije za aplikaciju vraćaju samo stupce iz §2 (pgTAP provjerava nazive).
- **Bez ritma pisanja i procjene autorstva:** ne čitaju se tempo, pauze, lijepljenja ni brisanja, ne broje se pritisnute tipke ni revizije, nema procjene autorstva.
- **Prag k = 5:** svaki redak opisuje skupinu studenata (studenti programa u tjednu, studenti u opsegu, mentorirani studenti programa). Redak čija skupina ima manje od 5 studenata ne izlazi iz baze, ni u ukupnim zbrojevima ni u retku `all`. Izvješće bez ijedne takve skupine sadrži samo redak naziva stupaca.
- **Podzbrojevi:** svaki broj retka, skupina i podzbrojevi, prolazi zamagljivanje: 0 ostaje 0, 1 do 4 je prazna ćelija, ostalo se zaokružuje nadolje na višekratnik 5. Iz razlike dvaju redaka, dvaju tjedana ili dvaju izvoza ne dobiva se točan mali broj.
- **Presjek:** tjedni završavaju na početku tekućeg tjedna, pa ponovljeni izvoz tijekom tjedna ne otkriva pojedini događaj. Opterećenje mentora je sadašnje stanje, ali isto zamagljeno.
- **Pomoćne funkcije** (`identity.report_*`, `app.report_evidence_weeks`) vide redove po osobi samo unutar baze, privatne su vlasniku i aplikacija ih ne može pozvati.
- **Poznata granica:** ukupni zbroj i zbroj prikazanih programa mogu se oduzeti. Zaokruživanje na 5 ostavlja razliku nesigurnom (do 4 po broju), ali je ne zatvara potpuno; potpuno zatvaranje (sekundarno izostavljanje) bilo bi zasebna odluka.

## 4. Tko izvozi

Samo potvrđeni administrator ustanove, i to samo svoju ustanovu: ustanova dolazi iz sesije, nikad iz zahtjeva. Svaki drugi račun (nastavnik, mentor, student, mrežni inženjer) dobiva 403, bez sesije 401, zahtjev koji nije s istog podrijetla 403. Administrator druge ustanove ne dobiva ništa iz tuđe: njegov izvoz broji samo njegovu ustanovu. Provjeru radi baza (`ZD401`, `ZD403`, `ZD422`).

SRV-IZVJESCA-CSV-SAMO-ADMIN (vlasnik 13. 12. 2026.: CSV izvješća ustanove vidi samo uloga admin): uloga se provjerava prije upita, pa račun koji nije potvrđeni administrator dobiva 403 i za neispravan upit, a samo administrator za njega dobiva 422. Ruta tada bazi šalje upit koji baza nakon provjere uloge odbija (`ZD422`), pa se ni tada ništa ne čita ni ne bilježi. Nepotvrđena ili opozvana uloga administratora ne otvara ništa, opozvana od trenutka opoziva, i uz živu sesiju. Pristup nikad ne daje odnos prema studentu ili radu (nastavnik kolegija, mentor), nego samo potvrđena uloga administratora vlastite ustanove. Matrica pristupa: `db/main/tests/366-institution-reports-admin-only.sql` (sve četiri funkcije izvješća ustanove, uz `app.read_thesis_report`) i `server/http/institution-reports/admin-only.pg.integration.test.ts` (svih pet ruta na stvarnoj bazi).

## 5. Zapis izvoza

Svaki uspješan izvoz upisuje se u `audit.institution_report_export`: ustanova, tko je izvezao (`exported_by`), kada (`exported_at`), koje izvješće, filtri (`week`, `programme`) i broj redaka. Upis je u istoj transakciji kao čitanje: odgovor ne izlazi iz baze bez zapisa, a zapis koji se ne može upisati ruši izvoz. Odbijen zahtjev (401, 403, 422) ne čita ništa i ne bilježi se.

Tablica je samo za dodavanje (okidači odbijaju `UPDATE`, `DELETE` i `TRUNCATE`), ima prisilni RLS i politiku samo za vlasnika (`ductus_identity`); aplikacija nema nikakvo pravo na nju.

## 6. Čuvanje

Brojevi se ne čuvaju; računaju se pri izvozu iz podataka koji se čuvaju po svojim pravilima. Zapis izvoza nema brojeve iz izvješća ni podatke o studentima, samo administratora i filtre; rok čuvanja zapisa određuje se zajedno s ostalim zapisima pristupa (§7).

## 7. Otvoreno

- **Čitanje zapisa izvoza:** nema rute koja zapis prikazuje; zapis vidi samo baza. Prikaz (npr. u zapisniku radnji) je zaseban zadatak.
- **Rok čuvanja zapisa izvoza** nije određen; čeka odluku o rokovima zapisa pristupa.
- **Studijski program** je razina studija; pravi program (npr. smjer) traži novi izvor podataka i odluku o modelu.
- **Uloga je sadašnja**, ne povijesna, kao u mjerenju korištenja.
- **Sekundarno izostavljanje** (§3, poznata granica).
- Prikaz u sučelju administratora (WEB) je zaseban zadatak.
