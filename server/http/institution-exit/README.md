# institution-exit

Izlaz ustanove iz usluge (PRAVO-IZVOZ-USTANOVA, plan M10.6-P02, F-04, D-274 MQ12; odluka vlasnika Ductus#2071 c.7641121757). Ugovor paketa je `server/contracts/institution-exit` ([ADR](../../../docs/adr/institution-exit.md)).

- `GET /api/v1/ops/institution-exits`: operaterov popis izlaza, najnoviji prvi.
- `POST /api/v1/ops/institution-exits`: operater upisuje pisani zahtjev ustanove (`institutionId`, broj iz urudžbenog zapisnika, oznaka primatelja). Druga otvorena izlazna obrada iste ustanove je 409.
- `POST /api/v1/ops/institution-exits/runs`: operater pokreće izvoz (`{"exitId"}`); odgovor je 202 čim izlaz radi, a posao (`job.ts`) zatim čita svaki izvor ustanove kroz jedini operaterov čitač u bazi i piše paket u privatnu mapu.

Operaterske putanje prolaze korake 3 i 8 (mreža, popis operatera, drugi faktor), a baza odbija račun bez operaterskog retka na snazi. Administrator ustanove, nastavnik i student nemaju rutu.

Paket (`storage.ts`) je u mapi `DUCTURA_INSTITUTION_EXIT_DIRECTORY` (lokalno `.local/institution-exits`; izvan razvoja i testa bez nje nijedan izvoz ne kreće, 503): `<exitId>/manifest.json`, `<exitId>/manifest.json.sha256` i `<exitId>/data/class-NN.jsonl` za svaku od 30 klasa podataka (klasa bez izvora je prazna datoteka). Svaki redak je `{"source":"shema.tablica","row":{…}}`. Izvoz samo čita: ništa se ne briše i ne mijenja. Predaja paketa primatelju (kanal, šifriranje, zapis predaje) je P03 i nije ovdje.
