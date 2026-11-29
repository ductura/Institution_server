# HTTP za operatorsko čitanje događaja

`GET /api/v1/ops/events?from=…&to=…[&after=…]` (S-1K.5-b, DAN-843-2) daje operateru jednu stranicu zapisa iz prozora `[from, to)`, onako kako ih maskira `public.operator_log` baze zapisa. Ugovor i vektori su u `server/contracts/routes/ops.ts` (DAN-843-1).

Putanja je operaterska (`/api/v1/ops`), pa do rute stiže samo zahtjev koji je prošao korak 3 (mreža) i korak 8 (živa sesija, račun s popisa operatora, potvrđen drugi faktor). Ruta sama redom provjerava:

- `Sec-Fetch-Site` koji nije `same-origin` daje 403 `forbidden`;
- bez žive sesije u kolačiću 401 `unauthenticated`;
- prozor: samo `from`, `to` i `after`, svaki najviše jednom, oblik iz ugovora, `from` < `to` i najviše 24 sata (točno 24 dopušteno); inače 422 `invalid_input`, a baza se ne pita;
- je li sesija još živa, preko glavne baze (`app.current_actor()` kroz `databases.main.actorReader`), jer baza zapisa sesiju ne poznaje: zatvorena ili istekla sesija daje 401 `unauthenticated` i kad korak 8 dobije portove koji ne pitaju (`tests/db/logout-old-cookie.integration.test.ts`), a greška glavne baze 503.

Čitač je `createDatabases().logsReader.operatorLog` (`server/database/operator-log`) nad zasebnom prijavom `LOGS_READER_DATABASE_URL`. Bez nje, kad baza ne odgovara ili kad jedan redak nije onakav kakav `operator_log` daje, cijela stranica je 503 `unavailable` uz `reportServerError` (samo vrsta greške, nikad token ni vrijednost). Odgovor se prije slanja još jednom provjerava shemom ugovora. `next` je `seq` zadnjeg događaja pune stranice (1000), inače `null`. Odgovor nosi `Cache-Control: no-store`.

Testovi: `ops-events.integration.test.ts` (svaki vektor, stvarni korak 8 iz `createLayers`, prozori, puna stranica, curenje tokena i adresa, prijava čitača koja nije postavljena).
