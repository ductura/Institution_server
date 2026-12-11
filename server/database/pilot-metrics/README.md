# Čitanje mjerila pilota

Jedan poziv `app.pilot_metrics()` preko `withActor` (migracija `20261202190500_pilot_metrics.sql`). Funkcija broji predaje, zahtjeve, potvrde i prijave problema do početka tekućeg dana (Zagreb), bez identifikatora i teksta, sama skriva male skupine i zaokružuje prikazane brojeve nadolje na višekratnik 5 (pgTAP `db/main/tests/208-pilot-metrics.sql`). Čitač to ponovno provjerava: redak s brojem koji nije 0 ni višekratnik 5 odbija kao neispravan, a `ZD401` vraća kao `unauthenticated`.

## Korištenje pilota za administratora ustanove

`createInstitutionUsageReader` jednim upitom čita `app.institution_usage_active()` i `app.institution_usage_flows()` (migracija `20261222150000_usage_metrics.sql`), pa oba dijela imaju isti presjek. Baza odlučuje tko čita (`ZD401` → `unauthenticated`, `ZD403` → `forbidden`) i sama skriva male skupine; čitač ponovno provjerava oblik (28 × 6 redaka, 2 × 4 koraka, svaki broj 0, višekratnik 5 ili `null`, jedan presjek) i inače baca. Što se broji: `docs/contracts/institution-usage-metrics-v1.md`.
