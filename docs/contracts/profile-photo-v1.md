# Vlastita slika profila v1

Zadatak: SRV-SLIKA (nalog orkestratora na Ductus#2064, c.7592503811). Status: **aditivno, unatrag kompatibilno** (API 1.270.0). Baza je `20261221950000_profile_photo.sql` (tablica `identity.profile_photo`, RPC `identity.my_profile_photo`, `identity.my_profile_photo_bytes`, `identity.set_my_profile_photo`, `identity.delete_my_profile_photo`); rute su montirane iz `server/http/profile-photo/` (`createProfilePhotoRoutesFor(databases.main)`). Lažni dev server ih odgovara iz memorije.

## Načela

- **Samo svoja slika, za svaku ulogu.** Osoba se uzima iz sesije, nikad iz tijela ni puta. Nijedna ruta ne imenuje drugi račun, pa tuđu sliku ne može čitati, mijenjati ni brisati nitko, bez obzira na ulogu. Tablica ima prisilni RLS (`profile_photo_session_owner`): red čita i piše samo vlasnik u svojoj ustanovi.
- **Bez slike ostaju inicijali.** `GET` daje `{photo: null}`; WEB tada prikazuje inicijale (`SideShellPerson.photo = null`).
- **Vrsta i veličina iz bajtova.** Samo PNG i JPEG, do 2 MiB (2 097 152 B) i 4096 px po strani. Vrstu poslužitelj čita iz strukture datoteke (isto čitanje kao privici rada), nikad iz zahtjeva. SVG, WebP, GIF, HTML i sve ostalo je `422 invalid_input`.
- **Bez lokacije.** Prije spremanja uklanjaju se Exif (i GPS), XMP, komentari i tekstualni dijelovi PNG-a; SHA-256, veličina i odgovor odnose se na spremljene bajtove.
- **Adresa nosi hash.** Bajtovi su na `/api/v1/me/profile-photo/{sha256}`, s `X-Content-Type-Options: nosniff`, `ETag` i `Cache-Control: private, max-age=31536000, immutable`; sigurnosni sloj dodaje `Content-Security-Policy: default-src 'none'`. Stari ili tuđi hash je 404.
- **Pohrana je postojeća baza** (PostgreSQL, `bytea`), bez novih servisa i tajni.
- Samo izmišljeni podaci u vektorima, fixtureima i primjerima.

## Rute

Pristup `signed_in`.

| ID rute                      | Metoda   | Put                               | Opis                                         |
| ---------------------------- | -------- | --------------------------------- | -------------------------------------------- |
| `me.profile-photo.get`       | `GET`    | `/api/v1/me/profile-photo`        | `{photo}` bez bajtova ili `{photo: null}`    |
| `me.profile-photo-image.get` | `GET`    | `/api/v1/me/profile-photo/{hash}` | bajtovi, `image/png` ili `image/jpeg`        |
| `me.profile-photo.put`       | `PUT`    | `/api/v1/me/profile-photo`        | `{imageBase64}` → spremljena slika `{photo}` |
| `me.profile-photo.delete`    | `DELETE` | `/api/v1/me/profile-photo`        | briše sliku; `204` i kad je nema             |

`photo` = `{url, mediaType, width, height, sha256, bytes, updatedAt}`. Tijelo `PUT` je kanonski standardni Base64, do 2 796 268 bajtova JSON-a.

## Kodovi grešaka

| Status | Kod                      | Kada                                                                                                                                             |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 401    | `unauthorized`           | nema žive sesije                                                                                                                                 |
| 404    | `not_found`              | `GET` bajtova pod starim, tuđim ili neispravnim hashom, ili bez slike                                                                            |
| 413    | `body_too_large`         | slika veća od 2 MiB ili tijelo preko granice                                                                                                     |
| 415    | `unsupported_media_type` | `PUT` bez `application/json`                                                                                                                     |
| 400    | `invalid_json`           | tijelo nije JSON                                                                                                                                 |
| 422    | `invalid_input`          | ključ viška, Base64 koji nije kanonski, vrsta koja nije PNG/JPEG, slika koja se ne može pročitati cijela, strana veća od 4096 px; `GET` s upitom |
| 503    | `unavailable`            | baza ne odgovara ili odgovor nije po ugovoru                                                                                                     |

`PUT` i `DELETE` imaju i zajedničke greške zaštite promjena (`MUTATION_GUARD`).
