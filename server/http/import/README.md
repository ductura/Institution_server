# import

`POST /api/v1/works/{documentId}/imports` i `POST /api/v1/works/{documentId}/imports/{importId}/confirm` (`work.imports.post`, `work.imports.confirm.post`, SRV-1803). Tanki HTTP rub: sesija, oblik zahtjeva i zatvoreni odgovori. Prvo pita bazu smije li student vlasnik uvoziti u rad (`import_gate`), tek onda `server/import` čita datoteku i gradi manifest, a `server/database/import` ga sprema. Pregled je označen izvorom `import` i vrstom dokaza `imported`; u rad ulazi tek potvrdom, koja je idempotentna. Tko smije odlučuje baza.

`GET /api/v1/works/{documentId}/imports` (`work.imports.get`, SRV-F4-PM2-R14-SRV, M8.13): popis uvoza rada, samo metapodaci (id, vrsta i oblik datoteke, veličina, normalizirani naziv ili null, osnovna revizija, vrijeme, stanje pending/confirmed/expired, vrijeme potvrde i događaj), najviše 200 najnovijih; nikad manifest, hash ni sadržaj. Isti odgovor za studenta vlasnika i nastavnika zadatka (`collaboration.list_imports`, odnos, C-23); tuđi, nepostojeći i neispravan rad su isti 404. Čitanje ništa ne zapisuje.

`POST /api/v1/works/{documentId}/imports/preview` (`work.imports.preview.post`, UVOZ-DOCX-FUSNOTE-SRV): isti rub i ista vrata (`import_gate`) kao `work.imports.post`, zatim `server/import` čita DOCX u dokument v4 (fusnote i tablice), gradi manifest `ductus-import-manifest-v2` i popis izostavljenog. Samo DOCX; PDF i ODT su 422 `invalid_document`. Ništa se ne sprema i pregled se još ne može potvrditi (ADR [manifest uvoza v2](../../../docs/adr/import-manifest-v2.md) §5).

`POST /api/v1/works/{documentId}/imports/review` (`work.imports.review.post`, UVOZ-PREGLED-BEZ-SLIKA-SRV): pregled s popisima prije odluke studenta. Ruta nema spremište slika, pa ne zapisuje ništa i svaku sliku broji u `omitted`; spremanje slika ostaje na `work.imports.preview-lists.post`. Jedina javlja i `formattingOmitted`, izostavljeno oblikovanje po vrsti (UVOZ-IZOSTAVLJENO-SRV).

Komentari iz DOCX-a (ED-POB-36-SRV): `work.imports.post`, `work.imports.review.post` i `work.imports.preview-lists.post` vraćaju studentu `comments` i `commentsUnread`, tekst i mjesto bez autora, inicijala i datuma. Samo su u tom odgovoru: u bazu, manifest i log ne idu ([pregled uvoza](../../../docs/contracts/import-preview-v4.md), „Komentari iz Worda”).

Granica veličine po fakultetu i vrsti rada (`size-limits.ts`, UVOZ-VECI-PROJEKTNI-SRV): nakon vrata (pa je tuđi rad i dalje 404 bez ikakvog čitanja granice) `work.imports.post` i `work.imports.preview.post` čitaju slug ustanove i vrstu rada (`server/database/import`) i datoteku fakulteta `config/faculties/<slug>/import-limits.json`. Datoteka veća od granice je 413 `body_too_large`, točno granica prolazi; neuspjelo čitanje je 503. Isto vrijedi za slike na `work.attachments.post` (`forImage`). Bez datoteke fakulteta vrijedi gornja granica ugovora i baze (2 MiB dokument, 5 MiB slika), pa se ponašanje ne mijenja. Granica nikad nije iznad gornje; viša vrijednost (npr. za projektni rad) ostaje zapisana i vrijedi kad se gornja granica podigne ugovorom i migracijom.

## Studio

`POST /api/v1/works/{documentId}/imports/studio` prihvaća pregledani paket na izričitu potvrdu studenta. JSON sadrži samo `fileBase64` i `packageHash`. Vrijedi manja od dviju granica, 2 MiB i dopuštena veličina uvoza na fakultetu za tu vrstu rada. Potvrda čuva podatke o izvoru. Umetanje sadržaja i spremanje revizije zasebne su radnje klijenta. Isti paket pri ponovnom pokušaju vraća izvorni popis prihvaćenih i preskočenih blokova te oznaku `repeated`.

`GET /api/v1/works/{documentId}/imports/studio/blocks/{blockId}` vraća zapis samo vlasniku. Uvezeni materijali ostaju označeni kao uvoz. Lokalno vrijeme izvoza i vrijeme potvrde na poslužitelju prikazuju se odvojeno. Ovi zapisi ne potvrđuju autorstvo.
