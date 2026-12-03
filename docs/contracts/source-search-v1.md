# Ugovor slobodne pretrage izvora, verzija 1

Status: nacrt (SRV-ED-IZVORI-PRETRAGA). Izvor: Ductus#2063 c.7379913976, ED-CIJELI stavka 14 (C-48, N-10).

## Ruta

`POST /api/v1/sources/search`, operacija `sources.search.post`, uz postojeći `sources.lookup.post` (DOI/ISBN). Dodatna ruta: postojeći ugovor se ne mijenja.

Zahtjev: `{ "query": string }`, 3 do 300 znakova nakon uklanjanja kontrolnih znakova i sažimanja razmaka; tijelo najviše 4096 bajtova; dodatni ključevi odbijeni.

Odgovor 200: `{ "results": [{ "source": <isti oblik kao u sources.lookup>, "doi"?: string }] }`, najviše 10 zapisa, najbolje podudaranje prvo; prazan popis kad nema podudaranja (nije greška).

## Pristup

Isti uvjeti kao `sources.lookup.post` (D-201, D-232, D-252): prijavljena sesija, uloga student u `demo-fakultet`, razvojni poslužitelj s lažnim OIDC-om i postavljen `SOURCE_LOOKUP_CONTACT`. Nastavnik i druga ustanova: 403 `forbidden`. Izvan razvoja: 503 `unavailable`, bez odlaznog poziva. Ruta ne čita ništa iz tablica studentskih radova, pa nema tuđih podataka za otkriti.

Greške: 400 `invalid_json`, 401 `unauthorized`, 403 `forbidden` i zaštita mutacije, 415 `unsupported_media_type`, 422 `invalid_input`, 429 `too_many_requests` (zaglavlje `Retry-After`), 503 `unavailable`, 503 `timeout`.

## Vanjski poziv

Crossref (javno, bez ključa): `GET https://api.crossref.org/works?query.bibliographic=<tekst>&rows=10&select=...`, fiksna HTTPS adresa, bez preusmjeravanja, rok 7 s, odgovor najviše 1 MiB, najviše jedan poziv u sekundi po procesu, `User-Agent` s kontaktom operatera. Šalje se samo upisani tekst pretrage; nikakav identitet studenta. Bez ključeva, tajni i plaćenih usluga. Nema predmemorije pretraga.

## Otvoreno

Odredišta pretrage za pilot ostaju prazna (OC-2): ruta radi samo uz gornje razvojne uvjete, a ne u pilotu, do pravnog mišljenja i DPIA.
