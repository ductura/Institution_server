# my-data-export

HTTP sloj preuzimanja mojih podataka (POST-SRV-MOJI-PODACI, odluka Daniel 12. 12. 2026., postavke i zvukovi) za svaku ulogu: `POST /api/v1/profile/my-data-exports` i `GET /api/v1/profile/my-data-export/{token}`. Port je `../../database/my-data-export`, migracija 20261225260000.

`POST` (tijelo točno `{}`) traži prijavljena osoba. Poslužitelj stvara jednokratni token poveznice (32 slučajna bajta, base64url), baza čuva samo njegov SHA-256, a token se vraća samo u odgovoru 201 (`no-store`) uz `expiresAt` (24 sata od zahtjeva). Već otvoren izvoz je 409 (`my_data_export_already_open`), četvrti zahtjev u 24 sata 429 (`my_data_export_daily_limit`).

`GET` ne traži sesiju: pravo nosi sama poveznica. Poveznica se iskoristi, podaci pročitaju i paket složi u istoj transakciji, pa paket koji se ne može složiti ostavlja poveznicu neiskorištenom (503). Paket se nigdje ne sprema. Druga, istekla, nepoznata ili neispravna poveznica daje isti 410.

`package.ts` slaže ZIP (`moji-podaci.zip`): `moji-podaci.json` (podaci kako ih je baza pročitala) i `moji-podaci.html` (isti podaci kao čitljiva stranica na hrvatskom, tekstovi iz `locales`, `myDataExport.page`; svaki podatak je escapean, stranica ne pokreće skripte i ništa ne učitava). Paket ne sadrži radove (njih daje `student.data-exports.post`) ni tuđe podatke. Studentove privatne bilježnice Studija (STUDIO-UGR-S7, dio `studioNotebooks`), vlastite poruke uz rad (dio `workMessages`, bez poruka drugih osoba) i vlastite bilješke uz imenovane verzije (dio `versionNotes`, ED-POB-54-SRV, bez bilješki koje je napisao drugi autor) nalaze se samo u `moji-podaci.json`; stranica ih još ne prikazuje jer za to treba tekst sučelja.
