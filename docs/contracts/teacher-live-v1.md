# Čitanje rada za nastavnika u API-ju 1.671.0

`GET /api/v1/teacher/works/{documentId}/live` (`teacher.work.live.get`) vraća nastavniku nepromjenjiv checkpoint posljednje važeće predaje. Imenovano dijeljenje omogućuje čitanje točno odabrane spremljene revizije novije od te predaje dok nastavnik ima ovlast i dijeljenje nije opozvano. Bez dostupne predaje ili dijeljenja odgovor je 204.

Zahtjev šalje `ductus-protocol: 1`. Ako preglednik šalje `Sec-Fetch-Site`, vrijednost je `same-origin`. Odgovori 200 i 304 nose `etag`, `ductus-live-state` i `ductus-live-revision`. Stanje `submitted` nosi i `ductus-live-attempt`. Stanje `shared` nosi reviziju. ETag pripada bajtovima, pa se oznaka stanja ili pokušaja može promijeniti i pri odgovoru 304. Poslužitelj bilježi nastavnikov pristup.

## Ispravak starog opisa `live.document.get`

Na `GET /api/v1/live/{documentId}` student i dalje dobiva vlastito dostupno stanje. Nastavnik dobiva posljednju važeću zabilježenu predaju, uključujući povrat na doradu, ili 204 kad predaje nema. Opis starog OpenAPI zapisa zadržan je za provjeru kompatibilnosti. Nastavnički klijenti za imenovano dijeljenje koriste novu rutu.
