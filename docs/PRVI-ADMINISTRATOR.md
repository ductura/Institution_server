# Prvi administrator ustanove

Operaterski postupak za imenovanje prvog administratora ustanove na stagingu i na produkciji (PRODUKCIJA-INFRA §5 korak 11, PROD-PRVI-ADMIN). Dokument koristi samo postojeće funkcije i skripte; ništa novo ne uvodi.

## Pravila

- Administratora ustanove imenuje **isključivo operater**, na **pisani zahtjev ustanove** (DAN-525, D-262 Q04). Nijedna uloga aplikacije ni sama aplikacija ne može imenovati prvog administratora; ekran u aplikaciji sam sebi ne daje administratorska prava.
- Prijava ostaje isključivo AAI@EduHr (D-09). Postupak ne dodaje način prijave; samo povezuje već postojeći račun s ulogom.
- Funkcija je `institution.appoint_institution_admin(user_id, request_ref)`. Ustanovu čita iz retka korisnika, pa je ne može pogriješiti ni zadati. Uz ulogu upisuje redak revizijskog traga (`audit.teacher_role_event`) s `request_ref` i bez osobe koja djeluje (operater nije korisnik ustanove).
- Funkcija radi **samo ulogom s `BYPASSRLS`** (politika traga veže vlasnika sheme, [STAGING.md](STAGING.md) §6 i „Otvoreno”). Ako vlasnik baze nema `BYPASSRLS`, **stani** i javi u Owner queue; ne zaobilazi to drugom ulogom ni izmjenom politike.
- Adresa baze vlasnika (`STG_MAIN_OWNER_URL`, `PROD_MAIN_OWNER_URL`) je tajna: živi samo u ljusci operatera, nikad u repou, zapisniku, PR-u ni komentaru.
- Migracije i ovaj postupak se na produkciju ne pokreću iz agenta. Postupak izvodi samo operater (Daniel).

## 1. Uvjeti (bez njih ne počinješ)

1. **Pisani zahtjev ustanove** s **urudžbenim brojem**. Zahtjev imenuje osobu i ustanovu. Urudžbeni broj postaje `request_ref`.
   - `request_ref` je običan tekst, 1 do 200 znakova, bez razmaka na rubovima i bez kontrolnih znakova (`institution.is_plain_label`); drukčiji ulaz funkcija odbija s `ZD422`.
   - U `request_ref` ide samo broj (npr. `URBROJ-2026-0123`), **nikad ime, e-pošta ni OIB**.
2. **Osoba se barem jednom prijavila preko AAI@EduHr** u aplikaciju te ustanove. Prijavom nastaje redak `identity.user_account`; bez njega nema koga imenovati (`ZD422`). Ako se još nije prijavila, zamoli ustanovu da se osoba prijavi, pa tek onda nastavi.
3. Ustanova postoji na ciljnom okruženju (osniva je operater platforme preko `POST /api/v1/ops/institutions` ili interne rute; obje idu kroz `identity.create_institution`) i migracije su primijenjene prema [OPERATIONS.md](OPERATIONS.md) §4.
4. Prije produkcije postoji svježa kopija baze ([pogon/backup.md](pogon/backup.md), `pnpm backup:create`).

## 2. Priprema ljuske

U novoj ljusci, samo za ovaj postupak:

```sh
# staging (probna izvedba)
export STG_MAIN_OWNER_URL='postgres://...@...render.com/ductura?sslmode=require'
# produkcija (tek nakon uspješne probe)
# export PROD_MAIN_OWNER_URL='postgres://...@...render.com/ductura?sslmode=require'
```

Provjeri da je vlasnik prava uloga s `BYPASSRLS` i da je baza ona prava:

```sh
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -At \
  -c "SELECT current_database(), rolbypassrls FROM pg_roles WHERE rolname = current_user"
# mora biti: ductura|t
```

Ako je `rolbypassrls` `f` ili ime baze nije `ductura`: **stani** i javi u Owner queue.

Podatke o zahtjevu drži u varijablama ljuske (vrijednosti su izmišljeni primjer):

```sh
export USTANOVA_SLUG='demo-ustanova'      # identity.institution.slug
export HR_EDU_ID='hrEduPersonUniqueID-osobe@ustanova.example'
export ZAHTJEV='URBROJ-2026-0123'          # urudžbeni broj, bez osobnih podataka
```

## 3. Probna izvedba na stagingu (uvijek ROLLBACK)

Probna izvedba pokazuje što bi se dogodilo, a ništa ne ostavlja. Cijela transakcija završava s `ROLLBACK`.

```sh
psql "$STG_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -v slug="$USTANOVA_SLUG" -v hr="$HR_EDU_ID" -v ref="$ZAHTJEV" <<'SQL'
BEGIN ISOLATION LEVEL READ COMMITTED;

-- 1. Osoba mora postojati (točno jedan redak).
SELECT u.id AS user_id, i.slug
  FROM identity.user_account u
  JOIN identity.institution i ON i.id = u.institution_id
 WHERE i.slug = :'slug' AND u.hr_edu_person_unique_id = :'hr' \gset

-- 2. Imenovanje: true = imenovan sada, false = već je bio aktivan administrator.
SELECT institution.appoint_institution_admin(:'user_id'::uuid, :'ref') AS imenovan;

-- 3. Provjera unutar transakcije: uloga i redak traga.
SELECT r.role, r.confirmed_at IS NOT NULL AS potvrdena, r.revoked_at IS NULL AS aktivna
  FROM institution.institution_role r
 WHERE r.user_id = :'user_id'::uuid AND r.role = 'admin';
SELECT e.kind, e.request_ref, e.actor_id IS NULL AS bez_aktera
  FROM audit.teacher_role_event e
 WHERE e.teacher_id = :'user_id'::uuid AND e.role = 'admin';

ROLLBACK;
SQL
```

Očekivano: `imenovan = t`, jedna aktivna potvrđena uloga `admin`, jedan redak traga `confirmed` s tvojim `request_ref` i `bez_aktera = t`; zatim `ROLLBACK`.

Ishodi i značenje:

| Ishod                                    | Značenje                                                      | Što                                               |
| ---------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------- |
| `\gset` ne postavlja `user_id` (greška)  | osoba se nije prijavila, ili slug / identifikator ne odgovara | vrati se na uvjete (§1), ne nagađaj identifikator |
| `ZD422`                                  | `request_ref` nije običan tekst, ili korisnik ne postoji      | ispravi ulaz                                      |
| `25000`                                  | transakcija nije `READ COMMITTED`                             | ne mijenjaj razinu                                |
| `ZD409`                                  | promjena odbijena provjerom                                   | ne ponavljaj naslijepo; javi u Owner queue        |
| `permission denied` / pad politike (RLS) | uloga nema `BYPASSRLS`                                        | stani, Owner queue (§2)                           |
| `imenovan = f`                           | osoba je već aktivan administrator; ništa nije upisano        | nije greška; produkcija će dati isto              |

Probu na stagingu ponovi s istim podacima prije produkcije samo ako se išta promijenilo (verzija baze, ustanova).

Ako na stagingu nema stvarnog računa osobe (pilot ustanova se prijavljuje samo na produkciji), proba se izvodi s izmišljenim demo računom iz seeda; stvarne osobe i zahtjevi ne idu u staging ([STAGING.md](STAGING.md), „Izmišljeni podaci”).

## 4. Produkcija

Tek nakon što je proba na stagingu prošla, a zahtjev i uvjeti iz §1 su provjereni drugi put.

1. Postavi `PROD_MAIN_OWNER_URL` u operaterovu ljusku i ponovi provjeru uloge iz §2 s tim URL-om (`ductura|t`).
2. Pokreni **istu** transakciju kao u §3 s `PROD_MAIN_OWNER_URL`, ali s `COMMIT` umjesto `ROLLBACK`, i samo ako je `imenovan = t`:

```sh
psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 \
  -v slug="$USTANOVA_SLUG" -v hr="$HR_EDU_ID" -v ref="$ZAHTJEV" <<'SQL'
BEGIN ISOLATION LEVEL READ COMMITTED;

SELECT u.id AS user_id
  FROM identity.user_account u
  JOIN identity.institution i ON i.id = u.institution_id
 WHERE i.slug = :'slug' AND u.hr_edu_person_unique_id = :'hr' \gset

SELECT institution.appoint_institution_admin(:'user_id'::uuid, :'ref') AS imenovan;

COMMIT;
SQL
```

3. Provjera nakon `COMMIT` (nova veza, samo čitanje):

```sh
psql "$PROD_MAIN_OWNER_URL" -v ON_ERROR_STOP=1 -At \
  -v slug="$USTANOVA_SLUG" -v hr="$HR_EDU_ID" <<'SQL'
SELECT r.role, r.confirmed_at IS NOT NULL, r.revoked_at IS NULL
  FROM institution.institution_role r
  JOIN identity.user_account u ON u.id = r.user_id
  JOIN identity.institution i ON i.id = u.institution_id
 WHERE i.slug = :'slug' AND u.hr_edu_person_unique_id = :'hr' AND r.role = 'admin';
SQL
```

4. Osoba se odjavi i ponovno prijavi preko AAI@EduHr; `GET /api/v1/me` mora uz ulogu `institution_admin` vratiti njezinu ustanovu.
5. Odmah zatvori ljusku ili `unset PROD_MAIN_OWNER_URL STG_MAIN_OWNER_URL HR_EDU_ID`. Povijest naredbi ljuske ne smije čuvati adresu baze.

## 5. Zapis

Operater zapisuje (u zapis izdanja ili Owner queue, **bez** imena, e-pošte, OIB-a i adrese baze): datum, ustanovu (slug), urudžbeni broj, ishod probe, ishod produkcije (`imenovan = t/f`) i tko je izveo.

## 6. Povratak

Imenovanje nema „poništi” u aplikaciji. Ako je imenovana pogrešna osoba, opoziv je isto operaterski, na novi pisani zahtjev, funkcijom `institution.revoke_institution_admin(user_id, request_ref)` (smije opozvati i zadnjeg administratora; ustanova tada ostaje bez administratora do novog zahtjeva). Opoziv može napraviti i administrator ustanove, odlaskom osobe (`POST /api/v1/institution/admin/people/{userId}/offboarding`, PRISTUP-ODLAZAK-SRV), ali ne za sebe, i tada ga `audit.institution_admin_event` bilježi kao `revoked` s tim administratorom. Redak traga ostaje (append-only). Migracije se ne vraćaju ([OPERATIONS.md](OPERATIONS.md) §5).

## Otvoreno

- **Ime baze i `rolbypassrls` na produkciji** nisu provjereni iz repoa; provjerava ih operater u §2 prije svakog izvođenja. Ako je `rolbypassrls` `f` (kao što je moguće na Renderu), način postavljanja prvog administratora je odluka vlasnika (B0.1, [STAGING.md](STAGING.md) „Otvoreno”).
- Postupak ne uvodi skriptu ni novu funkciju; skripta koja ovo omata bila bi nova funkcija i traži zaseban zadatak.
