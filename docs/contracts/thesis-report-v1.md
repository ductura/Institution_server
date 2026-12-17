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

## Dodatak: tjedan, studijski program i ukupni zbrojevi (SRV-IZVJESCA-USTANOVE-DODATAK)

Studio II (vlasnik 13. 12. 2026.), nalog Ductus#2074 c.7822961715. API 1.365.0, aditivno. Postojeće dvije rute ostaju kakve jesu (upit samo `academicYear`): `contracts:breaking` odbija nove parametre upita na postojećoj ruti, pa filtri dolaze kao nove rute.

### Rute

- `GET /api/v1/institution/thesis-overview/report/filtered` (`institution.thesis-report-filtered.get`): isti JSON kao `institution.thesis-report.get`.
- `GET /api/v1/institution/thesis-overview/report/filtered/csv` (`institution.thesis-report-filtered-csv.get`): isti stupci kao `institution.thesis-report-csv.get`.
- `GET /api/v1/institution/thesis-overview/report/totals/csv` (`institution.thesis-report-totals-csv.get`): izvoz ukupnih zbrojeva, jedan redak ispod retka naziva stupaca `academicYear;week;studyProgramme;works;submitted;defended;courses;activeAssignments`. Što nije suženo piše `all` (godina, program) ili `now` (tjedan). Zbroj manji od 5 je `<5`, zbroj skriven da se zaštiti manja skupina je `x`. Datoteka `thesis-report-totals.csv`.
- Upit svih triju: `academicYear`, `week` i `studyProgramme`, svaki najviše jednom; ništa drugo. Odgovori kao i prije: 200, 401, 403 (prije svake provjere upita), 404 za akademsku godinu bez kolegija i bez rada, 422, 503.

### Značenje filtara

- **`week`** (`YYYY-Www`, ISO tjedan od ponedjeljka do ponedjeljka, Europe/Zagreb, koji je završio prije tekućeg; isto kao u `institution.reports-export.get`): izvješće kakvo je bilo na kraju tog tjedna. Rad se broji ako mu je mentorstvo počelo prije kraja tjedna, u etapi zadnjoj zabilježenoj prije kraja tjedna; kolegij ako je napravljen prije kraja tjedna; zadatak je aktivan ako verzija koju je tada imao tada još nije prošla rok. Tekući ili budući tjedan i neispravan oblik daju 422. Ispitni rokovi su sadašnji popis rokova fakulteta.
- **`studyProgramme`** (`undergraduate`, `graduate`, `integrated`, `unknown`): razina studija studenta koju ustanova daje (`identity.student_study_status`), `unknown` bez retka; sadašnja razina, kao u CSV izvješćima ustanove. Sužava radove, predane, obranjene, vrste, etape i ispitne rokove. Kolegiji i aktivni zadaci nisu ni jednog programa i ostaju oni fakulteta.

### Skrivanje

Funkcija `app.read_thesis_report_filtered` (migracija `20261224030000_thesis_report_filters.sql`) vraća serveru sirove zbrojeve svake godine i svakog programa; argumente samo provjerava (ZD404, ZD422), ne filtrira. Server odlučuje skrivanje jednom nad svim odsječcima koje čitatelj može tražiti u istom trenutku: svaka godina i sve godine, svaki program i svi programi, i ukupni zbrojevi (zbroj svih godina). Odgovor bez programa zbroj je odgovora po programima, a ukupni zbroj zbroj je godina; te jednakosti ulaze u provjeru oduzimanjem kao i dosadašnje.

Skrivanje ide u dva koraka. Prvo se, kao do sada, odlučuje samo nad izvješćem bez programa (rute od prije daju iste brojeve kao prije ovog dodatka). Zatim se, uz to skrivanje, štite programi i zbrojevi: dok mala skupina ima prikazanog susjeda kojeg pokazuje samo suženi odgovor ili zbroj, skriva se on, a broj samog izvješća tek kad takvog nema. Prag „<5” i pravila skrivanja su ista; ako pokrivač ne nađe skrivanje ili premaši proračun, odgovor je 503.

### Granice

- Različiti tjedni su različiti trenuci: razlika dvaju tjedana pokazuje promjene između njih, kao i usporedba dvaju preuzimanja u različito vrijeme (opća granica izvješća sa zbrojevima, gore). Tjedan je samo završeni, pa se njegov odgovor ne mijenja dok se podaci tog razdoblja ne mijenjaju.
- Rad koji promijeni program (nova razina studija) broji se u sadašnjem programu i za prošle tjedne.
- S četiri programa kocka skrivanja je i do pet puta veća; izvješće koje premaši proračun provjere je 503, nikad djelomično.
- Matrica pristupa: `db/main/tests/366-institution-reports-admin-only.sql` i `server/http/institution-reports/admin-only.pg.integration.test.ts` (sve rute); značenje tjedna i programa: `db/main/tests/386-thesis-report-filtered.sql`.
