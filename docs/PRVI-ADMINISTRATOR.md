# Prvi administrator ustanove u produkciji

Postupak operatera za prvog administratora nove ustanove (D-262 Q04, D-297; `institution.appoint_institution_admin`, migracija `20261104130000_institution_admin_appointment.sql`). Odluka vlasnika 29. 11. 2026.: u produkciji isti obrazac kao seed na stagingu ([STAGING.md](STAGING.md), korak 6), kao jednokratni ručni postupak koji pokreće operater.

## Zašto ovako

Revizijski trag `audit.teacher_role_event` je pod prisilnim RLS-om, a pravilo vlasnika (`teacher_role_event_owner`) propušta samo retke nastavnika. Administratorski redak može upisati samo uloga koju pravilo ne veže; lokalno je to superuser. Upravljani PostgreSQL na Renderu nema superusera, a vlasnik baze ima `rolbypassrls = f` (provjereno na stagingu 29. 11. 2026.).

Zato se u **jednoj transakciji**:

1. doda privremeno pravilo koje vlasniku traga dopušta INSERT samo retka `role = 'admin'`;
2. pozove operaterski postupak `appoint_institution_admin`;
3. pravilo se obriše prije `COMMIT`-a.

Pravilo nikad nije vidljivo drugim sesijama (DDL u nepotvrđenoj transakciji), a pad bilo kojeg koraka vraća sve. Odgođena provjera iz migracije i dalje odbija aktivnog administratora bez `confirmed` retka postupka, pa se ovim putem ne može upisati ništa drugo.

## Preduvjeti

- **Pisani zahtjev ustanove** s urudžbenim brojem. Broj je `request_ref` (čista oznaka bez razmaka na rubovima, nikad ime). Zahtjev se arhivira izvan Ducture.
- **Osoba se jednom prijavila preko AAI@EduHr**, pa postoji njezin redak u `identity.user_account`. Postupak ne stvara račune.
- Operater zna njezin `hrEduPersonUniqueID` (iz zahtjeva) i `OIDC_ISSUER` produkcije.
- URL vlasnika baze samo u ljusci operatera (`PROD_MAIN_OWNER_URL`), nikad u repou, zapisu ni chatu.
- Provjera da se ne radi o drugom administratoru: drugog i svakog sljedećeg imenuje administrator u aplikaciji (`institution.admin_appoint_admin`, DAN-810), ne operater.

## Postupak

Najprije **proba na stagingu** s istim SQL-om i `ROLLBACK` umjesto `COMMIT` (demo račun, izmišljeni broj zahtjeva), zatim produkcija.

Proba 29. 11. 2026. na stagingu (PostgreSQL 17, vlasnik bez superusera i bez `BYPASSRLS`, račun `demo-student`, broj `STG-PROBA-1`, `ROLLBACK`): postupak vraća `true`, drugi poziv `false`, odgođene provjere migracije prolaze (`SET CONSTRAINTS ALL IMMEDIATE`); poslije su na tragu samo `teacher_role_event_owner` i prisilni RLS, a vlasnik nije član `ductus_identity`.

```bash
set -euo pipefail
: "${PROD_MAIN_OWNER_URL:?}" "${AAI_ISSUER:?}" "${AAI_UNIQUE_ID:?}" "${REQUEST_REF:?}"
# Privremeno članstvo vlasnika u ductus_identity, kao u koraku 6 staginga; uklanja se pri izlazu.
trap 'psql "$PROD_MAIN_OWNER_URL" -q -c "REVOKE ductus_identity FROM CURRENT_USER"' EXIT
psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -q \
  -c "GRANT ductus_identity TO CURRENT_USER WITH INHERIT FALSE, SET TRUE"
PGOPTIONS='-c role=ductus_identity' psql "$PROD_MAIN_OWNER_URL" -1 -v ON_ERROR_STOP=1 -q \
  -v issuer="$AAI_ISSUER" -v uid_aai="$AAI_UNIQUE_ID" -v ref="$REQUEST_REF" <<'SQL'
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
SELECT id AS admin_user FROM identity.user_account
 WHERE oidc_issuer = :'issuer' AND hr_edu_person_unique_id = :'uid_aai' \gset
CREATE POLICY prvi_admin ON audit.teacher_role_event AS PERMISSIVE
  FOR INSERT TO ductus_identity WITH CHECK (role = 'admin');
SELECT institution.appoint_institution_admin(:'admin_user', :'ref') AS imenovan \gset
\if :imenovan
\else
  DO $$ BEGIN RAISE EXCEPTION 'administrator nije upisan'; END $$;
\endif
DROP POLICY prvi_admin ON audit.teacher_role_event;
SQL
```

Ako osoba nema računa, `\gset` ne postavi `admin_user` i psql stane prije ikakve promjene. Ako je već aktivni administrator, postupak vraća `false` i transakcija se poništava.

## Provjera nakon postupka

1. Na tragu su samo pravilo vlasnika i prisilni RLS:
   `SELECT string_agg(polname, ',') || ' force=' || bool_and(c.relforcerowsecurity) FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE p.polrelid = 'audit.teacher_role_event'::regclass`
   mora vratiti `teacher_role_event_owner force=t`.
2. Vlasnik više nije član `ductus_identity` (`pg_auth_members`).
3. Osoba se prijavi i `GET /api/v1/me` javlja `institution_admin`; `/api/v1/institution/teachers` odgovara 200.
4. U zapis o radu operatera (izvan repoa): datum, urudžbeni broj, ustanova, tko je pokrenuo. Bez imena osobe u Ducturi.

## Otvoreno

- Tko je operater Ducture (D-305): do odluke postupak pokreće vlasnik.
- Operaterska konzola (D-274, P02) zamijenit će ovaj ručni postupak; do tada se ne gradi drugi put.
- Opoziv zadnjeg administratora (`revoke_institution_admin`) ide istim obrascem s pravilom za `kind = 'revoked'`; opisuje se kad zatreba.
