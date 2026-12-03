# Prikazni znak ustanove (institution-branding)

SRV-USTANOVA-ZNAK, Daniel 3. 12. 2026. (Ductus#2063): prikazni znak ustanove dolazi s poslužitelja, umjesto popisa upisanog u WEB.

## Podaci

Tablica `institution.branding`, jedan redak po ustanovi (migracija `20261221530000_institution_branding.sql`): kratka oznaka (1 do 6 znakova, jedan redak), naziv sveučilišta hr i en (neobavezno), logotip kao `bytea` (samo `image/png` ili `image/webp`, najviše 262 144 bajta, potpis datoteke se provjerava, nikad SVG), širina i visina (1 do 4096), SHA-256 bajtova, izvorni URL (`https://`), napomena o dopuštenju, `updated_at`, `updated_by` (administrator) ili `operator_request_ref` (operater).

RLS: čita svatko s potvrđenom (živom) sesijom te ustanove; nitko od aplikacijskih uloga ne piše izravno. Piše samo `app.put_institution_branding` (potvrđeni administrator vlastite ustanove) i `institution.operator_put_institution_branding(slug, nalog, …)` (operater platforme u vlastitoj sesiji vlasnika, bez granta aplikaciji, kao `institution.appoint_institution_admin`; ustanovu imenuje slugom, kao rute provisioninga, jer nijedna funkcija ne prima id ustanove — pgTAP 033, U1). Ćelije po ulogama su u `db/main/tests/313-institution-branding.sql`, katalog u `030-institution-access-matrix.sql`.

## Rute (API 1.225.0)

| Operacija                       | Metoda i putanja                               | Tko                                  |
| ------------------------------- | ---------------------------------------------- | ------------------------------------ |
| `institution.branding.get`      | `GET /api/v1/institution/branding`             | svatko s potvrđenom sesijom ustanove |
| `institution.branding-logo.get` | `GET /api/v1/institution/branding/logo/{hash}` | isto                                 |
| `institution.branding.put`      | `PUT /api/v1/institution/branding`             | potvrđeni administrator te ustanove  |

`institution.branding.get` daje `{shortLabel, universityNameHr, universityNameEn, logo, sourceUrl, permissionNote, updatedAt}`; `logo` je `{url, mediaType, width, height, sha256, bytes}` bez bajtova ili `null`. Ustanova bez znaka daje 200 sa svim poljima `null`; WEB tada prikazuje neutralni znak. `url` nosi SHA-256 kao verziju.

Logotip: bajtovi s ispravnim `Content-Type`, `X-Content-Type-Options: nosniff`, `ETag: "<sha256>"` i `Cache-Control: private, max-age=31536000, immutable`. Bilo koji drugi hash, hash druge ustanove i ustanova bez logotipa daju 404.

`institution.branding.put` zamjenjuje cijeli znak: `{shortLabel, universityNameHr, universityNameEn, sourceUrl, permissionNote, logoMediaType, logoBase64}`, JSON do 360 000 bajtova. `logoMediaType` i `logoBase64` su oba `null` (bez logotipa) ili oba zadana; Base64 mora biti kanonski, a bajtovi cijeli PNG ili WebP tog tipa. Za PNG se provjeravaju polja IHDR, CRC svakog dijela i paleta gdje je obvezna, a slikovni podaci (IDAT) se raspakiraju i moraju dati točno retke koje IHDR opisuje (vrsta filtra 0 do 4, ispravan Adler-32, ništa iza toka). Za WebP se bez dekodiranja boja čita cijeli tok bez gubitaka (`VP8L`) i alfa-ravnina (`ALPH`, jedna, ispred `VP8 `): prefiksni kodovi moraju biti potpuni, povratne reference unutar slike, a podaci ne smiju ponestati prije zadnjeg piksela; za `VP8 ` (s gubicima) particije moraju stati u chunk kako ih libwebp raspoređuje, a tokeni se ne čitaju. Raspakirani retci smiju imati najviše 4096 × 4097 bajtova (4096 × 4096 sivih 8-bitnih piksela ili 2048 × 2048 RGBA 8-bitnih), što se prosuđuje iz IHDR-a prije raspakiravanja; veće daje 422; oštećena datoteka s ispravnim okvirom daje 422. Sesija i uloga provjeravaju se prije čitanja logotipa: bez žive sesije 401, sesija bez potvrđene uloge administratora 403, pa tek onda 422 za neispravan logotip. Odgovor je spremljeni znak kao u GET-u. Prihvaćen PUT bilježi događaj kataloga `institution.branding_updated` (`hasLogo`).

`/me` i sesija se ne mijenjaju.

## Lokalni seed

`db/main/local/seed-institution-branding.sql` (`pnpm db:seed:branding`, nakon `pnpm db:seed`): „Demo fakultet” dobiva ERF, „Demo fakultet B” FPZ, PNG-ove iz WEB `packages/app/public/institution-branding/` bajt za bajt, provjerene SHA-256 iz `SOURCES.md`. Produkcijske podatke unosi operater ili administrator kroz rutu ili funkciju, nikad migracija ni seed.
