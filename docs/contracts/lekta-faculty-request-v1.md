# Lektina lista čekanja: „zatraži svoj fakultet” (lekta-faculty-request-v1)

Zadatak SRV-LEKTA-ZAHTJEV-USTANOVE (Ductus#2071). Prijedlog pisca wweblekta-ustanova (c.7636772975): gumb „zatraži svoj fakultet” u WEB-u (#1979) pošteno je onemogućen jer ugovor nije imao rutu ni pohranu. Ovaj ugovor ih dodaje: zahtjev ustanove koja nema Lektin profil, bez ikakvih osobnih podataka.

Status: PRIJEDLOG ugovora do neovisnog pregleda (migracija i prava, `Risk: critical`; spajanje uz ODOBRENO).

## Na žici (API 1.323.0)

| Ruta                                   | Što radi                                                                                                                                                                                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lekta.faculty-requests.post`          | `POST /api/v1/lekta/faculty-requests`, tijelo točno `{facultyName, studyName?}`. Svaki prijavljeni račun. Odgovor `204` bez tijela. `422 invalid_input` za naziv izvan granica, `429 too_many_attempts` za četvrti zahtjev računa u istom danu. |
| `app-admin.lekta-faculty-requests.get` | `GET /api/v1/app-admin/lekta-faculty-requests`, odgovor `{requests: [{facultyName, studyName, requestCount, firstRequestedOn, lastRequestedOn}]}`. Samo administrator aplikacije (`identity.app_admin`), svi ostali `403 forbidden`.            |

Obje rute bez sesije daju `401`; `POST` ima zaštitu mutacija (Origin, Sec-Fetch-Site, granice tijela, najviše 4096 bajtova), a `GET` s drugog sjedišta daje `403`.

## Naziv

`facultyName` i `studyName` imaju od 1 do 160 znakova (kodnih točaka) i barem jedan znak koji nije razmak. Svaki je jedan redak: bez kontrolnih znakova (ni tabulatora ni novog retka), bez znakova nulte širine i dvosmjernog oblikovanja te bez znaka `@`, pa se kao naziv ne može poslati adresa e-pošte. `studyName` koji izostane ili je `null` znači cijeli fakultet. Spremaju se obrezani, a niz razmaka postaje jedan razmak. Iste granice drže ugovor (`server/contracts/routes/lekta-faculty-requests.ts`) i baza (`institution.lekta_request_name`).

## Pohrana i privatnost

- `institution.lekta_faculty_request` ima samo redni broj, dva naziva i dan (UTC). Nema stupca za račun, ustanovu, e-poštu ni vrijeme, pa se zahtjev ne može povezati s pošiljateljem.
- Ograničenje je po računu: `institution.lekta_faculty_request_quota` drži samo račun, dan i broj poslanih zahtjeva (najviše 3). Nema poveznicu na zahtjev, a ni zahtjev nema račun, pa se dvije tablice ne mogu spojiti. Retke ranijih dana briše sljedeći zahtjev bilo kojeg računa. Kvota nema strani ključ prema računu, pa nikad ne priječi brisanje računa. Odbijen zahtjev (422) ne troši kvotu.
- Obje tablice imaju prisilni RLS i nijedno pravo uloge `ductus_app`; klijent piše i čita samo kroz `institution.submit_lekta_faculty_request` i `institution.lekta_faculty_requests` (SECURITY DEFINER). Račun dolazi iz sesije, nikad iz ulaza.

## Popis za administratora

Zahtjevi se grupiraju po nazivu fakulteta i studija bez obzira na velika i mala slova. Grupa pokazuje zadnji poslani oblik naziva, broj zahtjeva te prvi i zadnji dan. Najtraženiji su prvi, zatim najnoviji; najviše 1000 grupa. U popisu nema ničega što upućuje na račun.

## Pretpostavke

- „Admin” je administrator aplikacije (`app-admin.me.get`), ne administrator ustanove: lista čekanja je popis fakulteta bez Lektina profila, dakle izvan bilo koje postojeće ustanove.
- Zahtjev smije poslati svaki prijavljeni račun, i onaj čija ustanova već ima profil; WEB gumb prikazuje samo kad profila nema.
- Granice: 3 zahtjeva po računu u danu (UTC), 160 znakova po nazivu, 1000 grupa u popisu.

## Otvoreno za vlasnika

- Brisanje zahtjeva (rok čuvanja) nije određeno; zahtjev nema osobnih podataka, pa zasad ostaje.
- Popis za administratora nema stranicu u WEB-u; ruta je spremna za zaseban zadatak.
