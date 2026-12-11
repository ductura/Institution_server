# Čitanje potrošnje ustanove

Jedan poziv `app.institution_usage(slug, mjesec)` preko `withActor` (migracija `20261222110000_institution_usage.sql`, pgTAP `db/main/tests/338-institution-usage.sql`). Funkcija je SECURITY DEFINER samo za čitanje i daje jsonb sa zbrojevima jedne ustanove ili `NULL` za nepoznat slug. Čitač `ZD401` vraća kao `unauthenticated`, `ZD422` kao `invalid_month`, `NULL` kao `not_found`; oblik objekta provjerava `server/metrics` (`toInstitutionUsage`).
