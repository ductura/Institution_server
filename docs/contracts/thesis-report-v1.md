# Ugovor: izvješće za dekanat (thesis-report-v1)

NF-A-IZVJESCE-DEKANAT-SRV (Ductus#2064). Zbrojevi po skupinama za administratora fakulteta. API 1.291.0, aditivno uz `openapi/v1.json`.

## Rute

- `GET /api/v1/institution/thesis-overview/report` (`institution.thesis-report.get`): JSON.
- `GET /api/v1/institution/thesis-overview/report/csv` (`institution.thesis-report-csv.get`): isti zbrojevi kao CSV (UTF-8 s BOM-om, `;`, CRLF; tekst koji počinje s `= + - @` dobiva apostrof).
- Upit: `academicYear` (npr. `2026/2027`), najviše jednom; nijedan drugi parametar.
- Odgovori: 200, 401 bez sesije, 403 za svakoga tko nije administrator fakulteta, 404 za akademsku godinu bez kolegija i bez rada, 422 za neispravan upit, 503.
- Pristup (SRV-IZVJESCA-CSV-SAMO-ADMIN, vlasnik 13. 12. 2026.): samo potvrđeni, neopozvani administrator vlastite ustanove. Svaki drugi račun (nastavnik, mentor, student, nepotvrđena ili opozvana uloga administratora) dobiva 403 prije 404 i 422, pa ne saznaje ni postoji li akademska godina. Matrica pristupa: `db/main/tests/366-institution-reports-admin-only.sql` i `server/http/institution-reports/admin-only.pg.integration.test.ts`.

## Skupine i zbrojevi

- po akademskoj godini: radovi, predani, obranjeni, kolegiji, aktivni zadaci;
- po vrsti rada: radovi, predani, obranjeni;
- po etapi završnih radova: radovi;
- po ispitnom roku: radovi i obranjeni (rok je zadnji nepovučeni rok fakulteta koji je počeo najkasnije na dan obrane i u istoj akademskoj godini kao dan obrane; rad bez dana obrane, ili bez roka u toj godini, nije ni u jednom roku).

Akademska godina rada je godina početka mentorstva, računano od 1. listopada (Zagreb). „Predan” je rad čija je etapa iza „none”; „aktivan” je zadatak kolegija čija trenutačna verzija još nije prošla rok.

## Granice (PRODUCT §5)

Samo zbrojevi. Nema podataka po studentu ni mentoru, nema AI pokazatelja, ocjene rizika, sumnje ni rangiranja, nema mjera iz vremena pisanja. Skupina manja od 5 prikazuje se kao `"<5"`; shema odbija svaki drugi broj od 1 do 4. Skupina bez ikakvog zbroja se izostavlja.

Oduzimanjem se „<5” ne smije moći izračunati. Odgovor nosi zbrojeve istih radova po više dimenzija (godina je zbroj svojih vrsta rada i svojih etapa, „predani” su sve etape osim „none”, obranjeni su etapa „defended”), a odgovor za sve godine zbroj je odgovora za svaku godinu. Zato server, kad se neki „<5” od 1 do 4 iz prikazanih brojeva može izračunati (linearno ili iz granica: „<5” je od 0 do 4, a u retku vrste rada, etape ili ispitnog roka broj radova je od 1 do 4 jer takav redak postoji samo kad skupina ima barem jedan rad), skriva i jedan prikazani broj s kojim dijeli zbroj (najmanji koji ga sam pokriva, inače najmanji), i ponavlja dok se nijedan ne može izračunati. Takav broj je `null` u JSON-u i `x` u CSV-u (prazna ćelija i dalje znači „ne primjenjuje se”); znači „skriveno da se zaštiti manja skupina”, a vrijednost mu je barem 5. Skrivanje se odlučuje jednom nad svim godinama i nad zbrojem svih godina, pa se izrezuje tražena godina: isti broj je skriven u svakom odgovoru u kojem se pojavljuje. Nula koja se može izračunati ne imenuje nikoga i ne skriva se dodatno. Ako pokrivač ne nađe skrivanje koje zatvara svako curenje, server ne šalje izvješće nego 503. Provjera ima ukupni proračun rada po izvješću (oko jedne do dvije sekunde računanja); izvješće koje bi ga premašilo server također ne šalje nego vraća 503, nikad djelomično izvješće. Prag „<5” i pravila skrivanja se zbog proračuna ne mijenjaju. Granica: usporedba odgovora u različito vrijeme (prije i poslije jedne promjene) nije pokrivena; to je opća granica svakog izvješća sa zbrojevima. Pristup odlučuje baza (`app.read_thesis_report`, migracija `20261222180000_thesis_report.sql`): samo administrator fakulteta i samo vlastiti fakultet.
