# work-plan

HTTP rub plana rada iza panela „Struktura” (F4-PM2-R15-SRV, Ductus#2059; plan M5.14b, D-234): `work.plan.get` i `work.plan.put` na `/api/v1/works/{documentId}/plan`. Samo rub: živa sjednica (401), id rada dekodiran jednom (što nije id rada je isti 404 kao tuđi rad), za upis vrsta medija, ograničeno tijelo i oblik, zatim `server/database/work-plan`. Tko smije odlučuje baza (student vlasnik rada; mentor i nastavnici dobivaju 404, D-234 točka 2). Ugovor je u `docs/contracts/work-plan-v1.md`.

SRV-PLAN-VERZIJA (DAN-622): `work.plan.state.get` i `work.plan.state.put` na `/api/v1/works/{documentId}/plan-state` nose verziju plana. Upis šalje cijeli plan i `expectedStateVersion` (kanonski decimalni niz od `"0"` do `"9223372036854775807"`); na drugoj verziji je 409 `conflict` bez plana u odgovoru, a nevaljana ili nedostajuća verzija je 422. Pristup se provjerava prije verzije, pa je tuđi rad 404 na svakoj verziji. Stari `work.plan.put` ostaje i također povećava verziju (zatvara ga SRV-PLAN-V1-ZATVORI).

SRV-PLAN-V1-ZATVORI (DAN-622): `work.plan.put` je zatvoren. Redom: 401 bez žive sesije, 404 za id koji nije id rada i za rad koji nije pozivateljev (odnos čita `read` priključka baze), tek onda 410 `route_retired`; tijelo se ne čita i ništa se ne piše. Plan se piše samo kroz `work.plan.state.put`.
