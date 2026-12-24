# Ugovor pretrage Hrčka, verzija 1

Zadatak: HR-1 (stavka 6b, D-340). Plan: `ductura/.github` [`docs/plan/HRCAK-PRETRAGA.md`](https://github.com/ductura/.github/blob/main/docs/plan/HRCAK-PRETRAGA.md). Plan napada: [Ductus#2085](https://github.com/danielrisavi77-create/Ductus/issues/2085). Status: **aditivno, unatrag kompatibilno** (API 1.446.0). Bez migracije. Rizik: kritično.

Ovo je samo ugovor. Rukovatelj dolazi s HR-4, pa je ruta dotad u `CONTRACT_ONLY`: stvarni server je nema i odgovara 404. Funkcija ostaje isključena dok DPIA nije gotova. Do tada nema nijednog poziva prema Hrčku.

## Ruta

`POST /api/v1/sources/hrcak/search`, operacija `sources.hrcak-search.post`, `access: signed_in`.

Zahtjev: `{ "query": string }`, 3 do 300 znakova. Kontrolni znakovi se uklanjaju, a razmaci sažimaju; ako nakon toga ostanu manje od 3 znaka, odgovor je 422. Tijelo ima najviše 4096 bajtova, a dodatni ključevi se odbijaju. Upit je u tijelu, nikad u adresi.

Odgovor 200:

| Polje                     | Značenje                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `results`                 | najviše 10 članaka, najbolje podudaranje prvo; prazan popis nije greška                 |
| `results[].recordUrl`     | zapis na Hrčku, samo oblik `https://hrcak.srce.hr/<broj>`                               |
| `results[].source`        | isti oblik kao u `sources.lookup.post`, pa se dodaje u literaturu kao svaki drugi izvor |
| `results[].titleLanguage` | jezik naslova kako ga navodi Hrčak (npr. `hr`); nema ga ako ga Hrčak ne navodi          |
| `results[].doi`           | DOI, ako ga zapis ima                                                                   |
| `refreshedOn`             | dan zadnjeg uspješnog osvježavanja popisa                                               |

Podatak koji zapis nema izostaje; ništa se ne dopunjuje. Bez autora je `authors` prazan popis. Odgovor nema polje za sažetak, ključne riječi, tekst licencije ni datoteku.

## Pristup i redoslijed odgovora

1. Bez sesije: 401 `unauthorized`.
2. Tko nije student, ili je student ustanove kojoj pretraga nije uključena: 403 `forbidden`. To vrijedi i dok je pretraga isključena za cijelu platformu, pa odgovor ne otkriva postoji li popis.
3. Student koji smije pretraživati, a pretraga je isključena ili nema dovršenog popisa: 503 `unavailable`.

Neispravan zahtjev (400, 408, 413, 415, 422) i tuđe podrijetlo (403 zaštite mutacije) odbijaju se kao na `sources.search.post`. Previše upita: 429 `too_many_requests` sa zaglavljem `Retry-After`.

## Obveze poslužitelja (HR-4)

- Pretražuje se samo Ducturin popis; upit ne izlazi iz Ducture.
- Upit se ne sprema: ni u bazu, ni u zapise, ni u dojave grešaka, ni u mjerila. Nastavnik ne vidi da je student pretraživao.
- Upit je običan tekst: `%`, `_`, navodnici i operatori nemaju posebno značenje. Kvačice i velika slova ne utječu na rezultat.

## Obveze klijenta (HR-6)

- Uz svaki rezultat stoji poveznica `recordUrl` i izvor: „Hrčak - Portal hrvatskih znanstvenih i stručnih časopisa” ([politike Hrčka](https://hrcak.srce.hr/politike)).
- Naslov, autori i časopis prikazuju se kao običan tekst, i u izvozu.
- Bez rezultata piše „Nije pronađeno na Hrčku”, bez tvrdnje da izvor ne postoji.
- Kod 403, 404 i 503 mjesto pretrage se ne nudi, a ručni unos izvora radi. Pretraga nikad ne blokira predaju.
