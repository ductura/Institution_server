# Provjera podudarnosti rada v1

Zadatak: PODUDARNOST-SRV (Daniel, 26. 12. 2026.: „Ugradi to sad i u glavnu Ducturu”). Status: **aditivno, unatrag kompatibilno** (API 1.516.0). Izuzimanje izvora (PODUDARNOST-IZUZIMANJE-SRV, Daniel, 26. 12. 2026.: „Kreni s boljom pretragom, pa izuzimanje izvora”) ima migraciju `20261229140000`. Odluka: D-260 (Ductus `docs/DECISIONS.md`) i `.github` `docs/plan/PROVJERA-PODUDARNOSTI-ISTR.md`.

## Što radi

Poslužitelj šalje tekst rada zasebnom servisu (`ductura/Ductura-plagijat-cisto`, `src/servis/ugradnja.ts`) i vraća njegov izvještaj: koji se dijelovi teksta podudaraju s kojim izvorom, postotak podudarnosti i preslika izvora s označenim istim dijelom. Podudaranje je podatak o tekstu, ne tvrdnja o autorstvu; ne zaustavlja predaju i ne ulazi u ocjenu.

## Isključeno dok se ne odobri

Zadano je isključeno: `GET` odgovara `{ "state": "off" }`, `POST` `503`. Radi samo kad vrijedi sve: `NODE_ENV=development`, lažni OIDC, ustanova `demo-fakultet` te postavljeni `DUCTURA_SIMILARITY_URL` (adresa u vlastitoj mreži) i `DUCTURA_SIMILARITY_SECRET` (najmanje 32 znaka). Za stvarne radove D-260 traži pravno mišljenje i procjenu učinka, a pretraga interneta i ugovor o obradi, jer šalje odlomke pružatelju tražilice. Ovaj dokument ta odobrenja ne daje.

## Rute

- `GET /api/v1/works/{documentId}/similarity` (`work.similarity.get`): `off`, `not_submitted`, `none`, `running`, `failed`, `outdated`, `unreadable` ili `done` s izvještajem, popisom izuzimanja (`exclusions`) i udjelom bez izuzetih izvora (`share`).
- `POST /api/v1/works/{documentId}/similarity` (`work.similarity.post`): bez tijela, `202`; `429` s `Retry-After`; `503` kad je isključeno.
- `GET /api/v1/works/{documentId}/similarity/sources/{sourceId}?part=page|pdf` (`work.similarity-source.get`): preslika izvora, `text/html` ili `application/pdf`. Stranica nosi vlastiti CSP sa `sandbox`, bez skripti i bez pristupa kolačićima.
- `POST /api/v1/works/{documentId}/similarity/exclusions` (`work.similarity-exclusions.post`): nastavnik izuzima izvor, `{ sourceId, reason, text }`, `201`.
- `POST /api/v1/works/{documentId}/similarity/exclusions/{exclusionId}/restore` (`work.similarity-exclusion-restore.post`): vraća izvor, `{ text }`, `200`.

## Izvještaj u dva koraka

Servis prvo vraća usporedbu s vlastitom zbirkom i ranije pročitanim stranicama, a internet pretražuje nakon toga. Prvi rezultat je već `done`, ali nosi `internet.running: true`. Klijent tada mora napisati da pretraga još traje i pitati ponovno dok ne dobije `running: false`. Prvi rezultat se nikad ne prikazuje kao konačan.

## Navedena literatura

`report.references` (PODUDARNOST-LITERATURA, Daniel, 27. 12. 2026.: „kreni s ugradnjom provjere literature u aplikaciju”) kaže koje su stavke popisa literature pronađene u popisu radova s Hrčka i iz Dabra, s poveznicom na rad. `null` znači da usporedba nije napravljena. Popis nema knjiga ni većinu stranih izvora, pa nepronađena stavka ne znači da izvor ne postoji: vraća se samo ukupan broj stavki, bez popisa nepronađenih. Ne utječe na postotak.

Kad je uključena pretraga interneta, servis strane radove traži i u Crossrefu; šalje samo naslov, prezime prvog autora, godinu i DOI iz literature, nikad tekst rada. `foreign` kaže je li ta provjera isključena (`off`), još traje (`running`), gotova je (`done`) ili Crossref nije odgovorio za sve (`partial`). `retraction` je obavijest izdavača da je rad povučen (`retracted`), djelomično povučen (`partial`) ili pod upozorenjem (`concern`).

## Izuzimanje izvora

- Piše samo nastavnik ili mentor rada, i to nakon predaje. Student isti zapis čita, ali ga ne mijenja.
- Razlog je obvezan: jedan od četiri kao u `report-exclusion-v1` i obrazloženje od 1 do 2000 znakova. Vraćanje također traži obrazloženje.
- Zapis se nikad ne mijenja ni briše. Vraćeno izuzimanje ostaje vidljivo, a izvor se može ponovno izuzeti kao novi zapis.
- Naslov i adresu izvora poslužitelj uzima iz izvještaja, nikad iz zahtjeva, i pamti ih uz zapis.
- Izvještaj servisa ostaje kakav je bio. `share` je udio bez izuzetih izvora: riječ ispada samo ako je nema nijedan drugi izvor koji se broji. Bez izuzimanja `share` je jednak udjelu u izvještaju.
- Zapis pripada radu i izvoru, ne inačici, pa vrijedi i nakon ponovljene provjere.

## Postavke po zadatku

- `GET /api/v1/teacher/assignments/{assignmentId}/similarity-settings` (`teacher.assignment-similarity.get`): `{ enabled, settings }`. Bez zapisa je `settings: null` i vrijede zadane postavke. Dok je provjera isključena, `enabled` je `false`.
- `PUT` iste adrese (`teacher.assignment-similarity.put`): nastavnik zadatka sprema cijeli skup postavki. Dok je provjera isključena, odgovor je 503 i ništa se ne sprema.
- Postavke: `categories` (koje vrste podudaranja ulaze u postotak, od jedne do četiri, bez ponavljanja), `minWords` (8, 10, 15, 20 ili 30), `minSource` (0, 0,5, 1, 2 ili 5 %) i `without` (`paper`, `web` ili `null`: vrsta izvora koja se izostavlja). Zahtjev uz to nosi `own`; ako je `false`, vraćaju se zadane postavke.
- `work.similarity.get` u svim stanjima osim `off` i `not_submitted` vraća `settings`, pa student vidi pravila prije provjere i prije predaje. Student i nastavnik dobivaju iste postavke.
- `report` i `share` ostaju bez postavki zadatka; postotak po postavkama računa sučelje iz istog izvještaja, bez nove pretrage. Postavke ne mijenjaju tekst, izvještaj ni predaju.
- Migracija `20261229320000_assignment_similarity_settings.sql`: tablica `institution.assignment_similarity_setting` s RLS-om, a čita se i piše samo kroz RPC. Tko nije nastavnik zadatka, dobiva 404.

## Pristup

Iz odnosa (C-23), funkcijom `app.origin_work_access`. Student vidi provjere svoje inačice prije i poslije predaje. Nastavnik i mentor vide samo predanu inačicu: prije predaje dobivaju `not_submitted` i ne doznaju je li student već provjeravao. Predana inačica ima vlastitu provjeru, pa ranija studentova nikad ne postaje nastavnikova. Tuđ i nepoznat rad daju isti `404`.

## Granice

- Rezultat čuva servis, ne ova baza. U ovoj su bazi samo izuzimanja i vraćanja (`evidence.similarity_exclusion`, `evidence.similarity_exclusion_restore`).
- `work.report-exclusions.*` i dalje vrijedi samo za podrijetlo i podudaranje s asistentom.
- Parafrazu bez zajedničkih nizova riječi ne nalazi.
