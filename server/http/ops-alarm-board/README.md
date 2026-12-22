# ops-alarm-board

Ploča alarma i incidenata operatera (NF-O-ALARMI-SRV, Ductus#2064). Alarm je samo vrsta sustava (dostupnost, kopije, greške) i njegova vremena, nikad ponašanje korisnika; incident imenuje najviše ustanovu.

- `GET /api/v1/ops/alarms`: alarmi sustava, prvo otvoreni, s time tko ih je i kad potvrdio.
- `POST /api/v1/ops/alarms/acknowledgments`: operater potvrđuje alarm (`{"alarmId": "<uuid>"}`); potvrđen alarm ostaje kakav jest.
- `GET /api/v1/ops/incidents`: incidenti i operaterski dnevnik (potvrde, otvaranja i ažuriranja s bilješkom i stanjem).
- `POST /api/v1/ops/incidents`: operater otvara incident (ustanova ili sve, alarm, stanje, bilješka, javna poruka).
- `POST /api/v1/ops/incidents/updates`: novo stanje, bilješka i javna poruka; riješen incident je zatvoren (409).
- `GET /api/v1/service-notices`: javne poruke za vlastitu ustanovu računa i za sve, nikad tuđe i nikad bilješka; svaki račun sa sesijom.

Operaterske putanje prolaze korake 3 i 8 (mreža, popis operatera, drugi faktor), a baza odbija račun bez operaterskog retka na snazi. Svaka potvrda, otvaranje i ažuriranje upisuju se u `audit.ops_journal` (samo dodavanje). Montira ih `server/server.ts`.

`ops.incidents.post` i `ops.incident-updates.post` primaju neobvezni `requestKey` (UUID): jedan po pritisku gumba, isti pri ponovnom slanju istog zahtjeva. Isti ključ s istim sadržajem ne upisuje ništa novo i vraća **sadašnje** stanje incidenta, a ne ono koje je ostavio prvi zahtjev (operater treba živo stanje); isti ključ s drugim sadržajem je 422 za otvaranje, 409 za ažuriranje; pravo se provjerava prije ključa i ponovno pri ponavljanju. Vrijedi 24 sata, za taj račun i tu radnju.
