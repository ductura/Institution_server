# student-data-export

HTTP sloj izvoza podataka studenta (SRV-1308, nad SRV-1307): `GET` i `POST /api/v1/institution/student-data-exports`, `POST /api/v1/institution/student-data-exports/{exportId}/approve` `GET /api/v1/student/data-export/{token}` i `POST /api/v1/student/data-exports`. Pravila (zahtjev podnosi službenik referade koji nije administrator, odobrava administrator koji nije podnio zahtjev) odlučuje baza; ovdje su samo okvir zahtjeva i prijevod odgovora u problem+json.

`POST /api/v1/student/data-exports` (NF-S-IZVOZ-SVE-SRV): prijavljena osoba traži paket svih svojih radova (tijelo točno `{}`). Poslužitelj stvara jednokratni token poveznice (32 slučajna bajta, base64url), baza čuva samo njegov SHA-256, a token se vraća samo u odgovoru 201 (`no-store`). Već otvoren izvoz je 409 (`own_export_already_open`), više od tri vlastita zahtjeva u 24 sata je 429 (`own_export_daily_limit`); paket se preuzima istim `GET .../data-export/{token}`.

Preuzimanje ne traži sesiju: pravo nosi sama poveznica. Poveznica se iskoristi i paket pročita u istoj transakciji, pa paket koji se ne može pročitati ostavlja poveznicu neiskorištenom (503). Drugi dohvat, istekla, nepoznata ili neispravna poveznica daju isti 410.

`storage.ts` je pohrana paketa po id-u izvoza (lokalno `.local/student-data-exports`, inače `DUCTURA_STUDENT_DATA_EXPORT_DIRECTORY`) i hash tokena poveznice; posao iz `server/downloads/student-data-export` piše kroz istu pohranu, a radnik izvoza (PRAVO-IZVOZ-STUDENT) kroz `removeWrittenBefore` briše svaki paket i zaostalu privremenu datoteku stariju od 24 sata (ugovor export-recipient-v1 §6; ostale datoteke u mapi ne dira). `job.pg.integration.test.ts` je cijeli put na stvarnoj bazi (premješten iz `server/privacy`).
