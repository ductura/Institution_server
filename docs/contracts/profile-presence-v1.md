# Stanje prisutnosti v1

Zadatak: SRV-STANJE `srv-stanje` (nalog orkestratora na Ductus#2064). Status: **aditivno, unatrag kompatibilno** (API 1.268.0). Baza je `20261221900000_user_presence.sql` (tablica `identity.user_presence`, RPC `identity.my_presence`, `identity.set_my_presence`); rute su montirane iz `server/http/profile-presence/` (`createProfilePresenceRoutesFor(databases.main)`), pravilo je u `server/profile/presence.ts`. Lažni dev server ih odgovara iz memorije.

## Načela

- **Samo svoje stanje.** Osoba se uzima iz sesije, nikad iz tijela. Tablica ima prisilni RLS (`user_presence_session_owner`): red čita i piše samo vlasnik u svojoj ustanovi. Uloga ne daje pristup tuđem stanju (C-23).
- **Nema novih osobnih podataka.** Čuva se jedna od tri fiksne riječi.
- **Bez stanja nema kutića.** Dok osoba nije postavila stanje, odgovor je `{status: null}` i sučelje (`SideShellPerson.status {tone,label}`) ne crta kutić. `PUT {status: null}` briše red.
- **Nazivi su na sučelju.** Poslužitelj šalje samo kod; „Na mreži”, „Zauzet/Zauzeta”, „Odsutan/Odsutna” su tekstovi fronta.
- `profile.me.get` ostaje kakav jest (novo obavezno polje bi ga lomilo); stanje se čita zasebnom rutom.

## Rute

Obje na `/api/v1/profile/presence`, pristup `signed_in`.

| ID rute                | Metoda | Opis                                                             |
| ---------------------- | ------ | ---------------------------------------------------------------- |
| `profile.presence.get` | `GET`  | stanje osobe ili `null` ako ga nije postavila                    |
| `profile.presence.put` | `PUT`  | postavlja stanje (ili `null` za brisanje), odgovara kakvo je sad |

Oblik: `{status: "online" | "busy" | "away" | null}`. Tijelo `PUT` je do 256 bajtova.

## Kodovi grešaka

| Status | Kod                      | Kada                                           |
| ------ | ------------------------ | ---------------------------------------------- |
| 401    | `unauthorized`           | nema žive sesije                               |
| 415    | `unsupported_media_type` | `PUT` bez `application/json`                   |
| 400    | `invalid_json`           | tijelo nije JSON                               |
| 422    | `invalid_input`          | druga riječ, ključ viška ili manjka, drugi tip |
| 503    | `unavailable`            | baza ne odgovara ili odgovor nije po ugovoru   |

`PUT` ima i zajedničke greške zaštite promjena (`MUTATION_GUARD`).
