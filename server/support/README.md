# server/support

Područje iz [karte servera](../../docs/server-map.md) (DAN-851-2b). Servis prijave problema (DAN-851-2c2) prenosi odlučujući dio Ductus `handleProblemReport` (`src/server/support/problem-report-route.ts` na `81833ca`), od dekodiranja tijela do RPC-a, bez promjene logike. Nema `routes.ts`.

## Što radi

Prijava problema iz aplikacije (S-M-2, prijenos Ductus `support/problem-report`). Feature područje: servis je u `service.ts`, a ruta `POST /api/v1/support/problem-report` je u `server/http` (`support-problem-report.ts`, DAN-851-2d1) i montira je `server/server.ts` (DAN-851-2d2a), kao kod `profile`. Servis portu predaje samo tijelo koje je valjan UTF-8 i kanonski JSON (`canonicalizeJcs`) i koje prihvaća `parseProblemReport`, i to točno vrijednost parsera. Veličinu, rok, `Content-Type`, porijeklo i oblik tokena provjerava ruta. Pravila tijela su u domeni, [`server/domain/support`](../domain/support/README.md).

## Kontekst, rok čuvanja i brisanje (PIL-PRIJAVA-PROBLEMA-SRV)

Odluka vlasnika 11. 12. 2026. („Upiši sve”, provjera sa stvarnim korisnicima prije pilota), migracija `20261222160000_problem_report_context_retention.sql`:

- Uz ono što pošiljatelj upiše i zatvoreni tehnički kontekst (put stranice, verzija klijenta, preglednik, stanje spremanja, vrijeme) prijava od sada nosi i **ulogu** pošiljatelja u trenutku slanja (`institution_admin`, `network_engineer`, `teacher`, `mentor`, `student` ili `other`) i **verziju API-ja** poslužitelja. Ulogu određuje baza iz sesije, nikad tijelo zahtjeva; verziju šalje web proces u istoj transakciji (`app.problem_report_api_version`). Uloga nikad ne imenuje osobu. Prijave poslane prije ove migracije imaju u oba polja `null`.
- Sadržaj rada, tekst iz editora ni dokazi nikad ne ulaze u prijavu: osim opisa svako je polje iz zatvorenog skupa ili sidrenog uzorka (pgTAP `122`).
- **Rok čuvanja: 180 dana od slanja.** Nakon toga `identity.purge_problem_reports(p_before)` briše prijavu zajedno s tragom stanja; izvršava je samo `ductus_retention`, a rez mlađi od 180 dana baza odbija (`ZD422`). Trag stanja ostaje nepromjenjiv: izmjena i pražnjenje se odbijaju, a brisanje retka samo kad je njegova prijava starija od roka (pgTAP `340`).
- Posao `purge_problem_reports` (`purge-problem-reports.ts`) jednom dnevno briše prijave poslane prije početka termina umanjenog za 180 dana; na popisu je `EXECUTE_ALLOWED` rasporeda (`server/database/queue/schedule`). U stvarnom procesu radnika registrira ga sastavljač `server/http/worker-composition.ts` (`registerPurgeProblemReports` nad portom `createProblemReportRetention` iz `server/database`, prijava `RETENTION_DATABASE_URL`, član samo `ductus_retention`), a izvodi radnik zadržavanja `server/worker/retention` jednom za svaki dnevni termin. Bez te prijave posao se ne registrira i radnik pri pokretanju piše `worker.retention.not_configured`.
- Bez vanjskih servisa i bez e-pošte.

## Tko ga zove

Samo `http`: servis ruta, a posao zadržavanja sastavljač radnika (`server/http/worker-composition.ts`).

## Koje podatke dira

`identity.problem_report` u glavnoj bazi, samo kroz RPC `identity.submit_problem_report()` (port `ProblemReportStore` iz `server/database`, DAN-851-2c1). Tko prijavljuje i za koju ustanovu dolazi iz sesije, nikad iz tijela.

## Što izvozi

- `registerPurgeProblemReports(register, port)`, `purgeProblemReportsJob(port)`, `problemReportsCut(slot)`, `PURGE_PROBLEM_REPORTS_JOB`, `PURGE_PROBLEM_REPORTS_EVERY_MS`, `PROBLEM_REPORT_RETENTION_DAYS` i tipove `ProblemReportsPort`, `PurgeProblemReportsJob` (`purge-problem-reports.ts`).
- `createSupportService({ store })` i tip `SupportService` (`service.ts`): `submitProblemReport(token, bytes)` vraća `Result<string>` s referencom (docs/CODE_STYLE.md §8). Servis nikad ne baca na ulazu i ništa ne zapisuje.
- `PROBLEM_REPORT_INVALID_JSON` (UTF-8 ili JSON ne prolazi; Ductus 400 `invalid_json`) i `PROBLEM_REPORT_INVALID_BODY` (tijelo nije kanonsko, `canonicalizeJcs` baca ili ga domena odbije; Ductus 422 `invalid_input`), popisane u `SUPPORT_ERRORS`; tekst je u `locales/hr.json` pod `problemReport`. Ostale greške dolaze iz porta (`PROBLEM_REPORT_*`) nepromijenjene; ruta (2d1) i `PROBLEM_REPORT_INVALID` porta (ZD422) i `PROBLEM_REPORT_INVALID_BODY` šalje kao 422 `invalid_input`.

## Što ne smije uvoziti

Smije uvoziti samo `settings`, `log`, `metrics`, `domain` i `database`, i to kroz njihov `index.ts`. `database` uvozi samo s `import type` (tip porta); adapter mu predaje `http`. Ne uvozi `http`, `contracts`, `session` ni `test-server`. S drugim feature područjima dijeli podatke samo kroz bazu i RPC. Popis je u [karti servera, §2](../../docs/server-map.md#2-dopušteni-uvozi); provjera je lint `local/area-boundary`.
