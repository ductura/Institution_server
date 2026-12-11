# Ugovor: izvješće za dekanat (thesis-report-v1)

NF-A-IZVJESCE-DEKANAT-SRV (Ductus#2064). Zbrojevi po skupinama za administratora fakulteta. API 1.284.0, aditivno uz `openapi/v1.json`.

## Rute

- `GET /api/v1/institution/thesis-overview/report` (`institution.thesis-report.get`): JSON.
- `GET /api/v1/institution/thesis-overview/report/csv` (`institution.thesis-report-csv.get`): isti zbrojevi kao CSV (UTF-8 s BOM-om, `;`, CRLF; tekst koji počinje s `= + - @` dobiva apostrof).
- Upit: `academicYear` (npr. `2026/2027`), najviše jednom; nijedan drugi parametar.
- Odgovori: 200, 401 bez sesije, 403 za svakoga tko nije administrator fakulteta, 404 za akademsku godinu bez kolegija i bez rada, 422 za neispravan upit, 503.

## Skupine i zbrojevi

- po akademskoj godini: radovi, predani, obranjeni, kolegiji, aktivni zadaci;
- po vrsti rada: radovi, predani, obranjeni;
- po etapi završnih radova: radovi;
- po ispitnom roku: radovi i obranjeni (rok je zadnji nepovučeni rok fakulteta koji je počeo najkasnije na dan obrane; rad bez dana obrane nije ni u jednom roku).

Akademska godina rada je godina početka mentorstva, računano od 1. listopada (Zagreb). „Predan” je rad čija je etapa iza „none”; „aktivan” je zadatak kolegija čija trenutačna verzija još nije prošla rok.

## Granice (PRODUCT §5)

Samo zbrojevi. Nema podataka po studentu ni mentoru, nema AI pokazatelja, ocjene rizika, sumnje ni rangiranja, nema mjera iz vremena pisanja. Skupina manja od 5 prikazuje se kao `"<5"`; shema odbija svaki drugi broj od 1 do 4. Skupina bez ikakvog zbroja se izostavlja. Pristup odlučuje baza (`app.read_thesis_report`, migracija `20261222060000_thesis_report.sql`): samo administrator fakulteta i samo vlastiti fakultet.
