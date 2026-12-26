# Provjera podudarnosti rada v1

Zadatak: PODUDARNOST-SRV (Daniel, 26. 12. 2026.: „Ugradi to sad i u glavnu Ducturu”). Status: **aditivno, unatrag kompatibilno** (API 1.488.0, bez migracije). Odluka: D-260 (Ductus `docs/DECISIONS.md`) i `.github` `docs/plan/PROVJERA-PODUDARNOSTI-ISTR.md`.

## Što radi

Poslužitelj šalje tekst rada zasebnom servisu (`ductura/Ductura-plagijat-cisto`, `src/servis/ugradnja.ts`) i vraća njegov izvještaj: koji se dijelovi teksta podudaraju s kojim izvorom, postotak podudarnosti i preslika izvora s označenim istim dijelom. Podudaranje je podatak o tekstu, ne tvrdnja o autorstvu; ne zaustavlja predaju i ne ulazi u ocjenu.

## Isključeno dok se ne odobri

Zadano je isključeno: `GET` odgovara `{ "state": "off" }`, `POST` `503`. Radi samo kad vrijedi sve: `NODE_ENV=development`, lažni OIDC, ustanova `demo-fakultet` te postavljeni `DUCTURA_SIMILARITY_URL` (adresa u vlastitoj mreži) i `DUCTURA_SIMILARITY_SECRET` (najmanje 32 znaka). Za stvarne radove D-260 traži pravno mišljenje i procjenu učinka, a pretraga interneta i ugovor o obradi, jer šalje odlomke pružatelju tražilice. Ovaj dokument ta odobrenja ne daje.

## Rute

- `GET /api/v1/works/{documentId}/similarity` (`work.similarity.get`): `off`, `not_submitted`, `none`, `running`, `failed`, `outdated`, `unreadable` ili `done` s izvještajem.
- `POST /api/v1/works/{documentId}/similarity` (`work.similarity.post`): bez tijela, `202`; `429` s `Retry-After`; `503` kad je isključeno.
- `GET /api/v1/works/{documentId}/similarity/sources/{sourceId}?part=page|pdf` (`work.similarity-source.get`): preslika izvora, `text/html` ili `application/pdf`. Stranica nosi vlastiti CSP sa `sandbox`, bez skripti i bez pristupa kolačićima.

## Pristup

Iz odnosa (C-23), funkcijom `app.origin_work_access`. Student vidi provjere svoje inačice prije i poslije predaje. Nastavnik i mentor vide samo predanu inačicu: prije predaje dobivaju `not_submitted` i ne doznaju je li student već provjeravao. Predana inačica ima vlastitu provjeru, pa ranija studentova nikad ne postaje nastavnikova. Tuđ i nepoznat rad daju isti `404`.

## Granice

- Rezultat čuva servis, ne ova baza; nema nove tablice ni zapisa u evidenciji.
- Isključenje izvora s razlogom (`work.report-exclusions.*`) još ne poznaje stavku izvještaja podudarnosti; to je sljedeći korak, kao nova ruta ili inačica.
- Parafrazu bez zajedničkih nizova riječi ne nalazi.
