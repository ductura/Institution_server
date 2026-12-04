# Prikvačena mjesta v1

Zadatak: SRV-ME-PINS (nalog orkestratora na Ductus#2063). Status: **aditivno, unatrag kompatibilno** (API 1.238.0). Baza je `20261221640000_me_pins.sql` (tablica `identity.user_pins`, RPC `identity.my_pins`, `identity.set_my_pins`); rute su montirane iz `server/http/me-pins/` (`createMePinsRoutesFor(databases.main)`), pravilo popisa je u `server/profile/pins.ts`. Lažni dev server ih odgovara iz memorije.

## Načela

- **Samo svoj popis.** Osoba se uzima iz sesije, nikad iz tijela. Tablica ima prisilni RLS (`user_pins_session_owner`): red čita i piše samo vlasnik u svojoj ustanovi. Uloga ne daje pristup tuđem popisu.
- **Nema novih osobnih podataka.** Čuvaju se samo putanje unutar aplikacije i nazivi koje je osoba sama upisala.
- **Piše se cijeli.** `PUT` zamjenjuje cijeli popis i čuva redoslijed. Prazan popis briše red.
- Isto pravilo provjeravaju ugovor, domena i baza (`identity.is_pin_list`). Test `server/http/me-pins/rules.test.ts` drži ih jednakima.
- Samo izmišljeni podaci u vektorima, fixtureima i primjerima.

## Rute

Obje na `/api/v1/me/pins`, pristup `signed_in`.

| ID rute       | Metoda | Opis                                              |
| ------------- | ------ | ------------------------------------------------- |
| `me.pins.get` | `GET`  | prikvačena mjesta redom; prazan popis ako ih nema |
| `me.pins.put` | `PUT`  | zamjenjuje cijeli popis, odgovara kakav je sad    |

Oblik: `{pins: [{href, label}]}`, najviše 5 mjesta.

- `href`: relativna putanja unutar aplikacije, od 1 do 256 znakova. Počinje s `/`, nigdje nema `//`, nema sheme ni hosta, razmaka ni obrnute kose crte. Dopušteni su samo znakovi putanje, upita i fragmenta URL-a, a `%` samo ispred dvije heksadekadske znamenke.
- `label`: običan tekst od 1 do 60 znakova, brojeno u Unicode kodnim točkama (znak izvan BMP-a je jedan znak, kombinirani naglasak je zaseban znak). Nije samo razmak i nema kontrolnih znakova, prijeloma retka ni ijednog znaka iz klase `Bidi_Control` (U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069) ni osamljenog UTF-16 surogata (`invalid_pin_label`). Arapska i hebrejska slova su dopuštena.
- Tijelo `PUT` je do 4096 bajtova.

## Kodovi grešaka

| Status | Kod                      | Kada                                                        |
| ------ | ------------------------ | ----------------------------------------------------------- |
| 401    | `unauthorized`           | nema žive sesije                                            |
| 415    | `unsupported_media_type` | `PUT` bez `application/json`                                |
| 400    | `invalid_json`           | tijelo nije JSON                                            |
| 422    | `too_many_pins`          | više od 5 mjesta (`errors.tooManyPins`)                     |
| 422    | `invalid_pin_href`       | neispravan `href` (`errors.invalidPinHref`)                 |
| 422    | `invalid_pin_label`      | neispravan `label` (`errors.invalidPinLabel`)               |
| 422    | `invalid_input`          | bilo koji drugi oblik: ključ viška ili manjka, pogrešan tip |
| 503    | `unavailable`            | baza ne odgovara ili odgovor nije po ugovoru                |

`PUT` ima i zajedničke greške zaštite promjena (`MUTATION_GUARD`). Redoslijed provjere je oblik, zatim broj mjesta, zatim polja redom. Prvo neispravno polje daje kod.
