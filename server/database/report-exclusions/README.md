# Port isključenja iz izvještaja o radu (IZVJ-UKLONI-IZVOR-SRV)

`createReportExclusions(withActor)` ima tri radnje nad migracijom `20261226110000`:

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- `list(token, documentId)` čita `app.report_exclusions`: sva isključenja rada s vraćanjima, isto za studenta vlasnika i nastavnike rada;
- `exclude(token, documentId, { target, reason, text })` zove `app.exclude_from_report` i u istoj transakciji čita upisani zapis;
- `restore(token, documentId, exclusionId, text)` zove `app.restore_to_report` i čita zapis s vraćanjem.

Izvorni izvještaj (rasponi podrijetla, podudaranja s pomoćnikom) se ne mijenja; isključenje je sloj iznad njega i nikad se ne briše.

Odbijanja su ishodi: ZD401 `unauthenticated`, ZD403 `not_found`, ZD422 `invalid`, ZD409 `conflict`, sve ostalo `unavailable`. Redak izvan očekivanog oblika je `unavailable`.

Test: `report-exclusions.test.ts`.
