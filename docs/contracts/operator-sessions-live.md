# Žive sesije v1: pregled za operatera i administratora ustanove

SRV-OP-SESIJE-UZIVO `op-sesije-uzivo`, `Risk: critical`. Nalog vlasnika od 3. 12. 2026. (Ductus#2063, c.7380363203): živi pregled sesija za operatera. Ugovor je aditivan: dvije nove rute GET, nijedna postojeća se ne mijenja. Verzija API-ja je 1.220.0.

## 1. Rute

Nalog traži jednu rutu `operator.sessions.live`, a prava „operater vidi sve ustanove, administrator ustanove samo svoju”. Baza ne poznaje račun operatera (D-172 je otvorena; `server/roles/account-kinds.ts`): operatera određuje samo korak 8 cjevovoda (popis operatera na poslužitelju i potvrđeni drugi faktor) na putanjama `/api/v1/ops`, a koraci 3 i 8 administratoru ustanove tu putanju zatvaraju. Zato isti odgovor ima dvoja vrata:

| Ruta                            | Putanja                             | Tko                                                               | Opseg                  |
| ------------------------------- | ----------------------------------- | ----------------------------------------------------------------- | ---------------------- |
| `ops.sessions-live.get`         | `/api/v1/ops/sessions/live`         | operater (korak 3: mreža; korak 8: popis operatera, drugi faktor) | sve ustanove           |
| `institution.sessions-live.get` | `/api/v1/institution/sessions/live` | potvrđeni administrator ustanove (odlučuje baza); svi ostali 403  | samo vlastita ustanova |

Imena slijede pravilo `<područje>.<ime>.<metoda>` iz `server/contracts/schema`. Dok poslužitelj nema popis operatera (`NO_OPERATORS` u `server.ts`), operaterska vrata su zatvorena (403), kao i ostale operaterske rute.

## 2. Što je živa sesija

Stanje `active` iz `identity.session_state` (migracija `20261116180000`): sesija nije zatvorena, nije istekla i viđena je u zadnja 2 sata; isti uvjet kao `app.current_actor`. Nema nove tablice ni stupca: čita se `identity.session` (migracija `20261221390000_operator_sessions_live.sql`). Metrika `active_sessions` (`server/metrics`) zasad nema pisca, pa broj dolazi iz iste tablice istim uvjetom.

Poznata granica: poslužitelj prekida neaktivnu sesiju po postavci `network.session_idle_minutes` (zadano 30 minuta, `401 session_idle_expired`), a baza tek nakon 2 sata. Sesija neaktivna između te dvije granice broji se kao živa.

## 3. Odgovor

- `asOf`: vrijeme baze u trenutku čitanja.
- `total`: broj živih sesija u opsegu.
- `byRole`: svih šest uloga uvijek istim redom, i s 0. Uloga sesije je prva koja vrijedi za račun: `institution_admin` (potvrđeni administrator), `network_engineer` (imenovanje na snazi), `mentor` (otvoreno mentorstvo kao mentor), `teacher` (potvrđena uloga nastavnika), `student` (studentska pripadnost zadnje prijave), `none`. Jedna uloga po sesiji, pa je zbroj jednak `total`.
- `byInstitution`: svaka ustanova s barem jednom živom sesijom, poredano po `institutionId`.
- `sessions`: najviše 100 sesija poredanih po (`issuedAt`, `sessionId`). Svaka ima `sessionId` (UUID retka, nikad token ni njegov hash), `issuedAt` (`created_at`), `lastSeenAt`, `userId` (interni UUID računa, bez imena, e-pošte i OIB-a), `role` i `institutionId`. Vremena su zaokružena na milisekunde, kao i kursor.
- `next`: par (`afterIssuedAt`, `afterSessionId`) zadnje sesije kad je stranica puna (100), inače `null`. Puna stranica može voditi na praznu.

Upit smije imati samo `afterIssuedAt` (točno oblik `Date.toISOString`) i `afterSessionId` (UUID malim slovima), oba ili nijedan, svaki jednom. Sve drugo je 422 i ništa se ne čita. Brojevi i stranica čitaju se u istoj transakciji, ali svaki svojom naredbom (READ COMMITTED), pa se između njih može razlikovati sesija koja se upravo zatvorila.

## 4. Greške

| Status | Kod                                                                  | Kada                                                                                                  |
| ------ | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 401    | `unauthenticated` (operater, kao korak 8), `unauthorized` (ustanova) | bez kolačića ili bez žive sesije                                                                      |
| 403    | `forbidden`                                                          | zahtjev s drugog mjesta (`Sec-Fetch-Site`); korak 3 ili 8 za operatera; račun koji nije administrator |
| 422    | `invalid_input`                                                      | upit izvan pravila iz §3                                                                              |
| 503    | `unavailable`                                                        | baza nedostupna ili redak izvan ugovora (nikad kraća stranica)                                        |

## 5. Zapis čitanja

Svako čitanje s odgovorom 200 predaje dnevniku jedan događaj kataloga `operator.sessions_viewed` (`server/log/events/catalog.ts`): `scope` (`institution` ili `all`), `institutionId` i `userId` računa koji je čitao te `returned` (veličina stranice). Vrsta računa je `institution_admin` za administratora, a za operatera `anonymous`, jer operater nije vrsta računa (isto kao `authz.operator_denied`). Ime događaja ima dva dijela jer ih oblik `log_entry.kind` dopušta točno dva (`operator.sessions.viewed` iz naloga ne prolazi provjeru). Zapis se ne čeka: čitanje ne čeka dnevnik, a neuspio upis gubi samo taj zapis. Bez baze dnevnika (`LOGS_DATABASE_URL`) ruta odgovara, ali ništa ne zapisuje.

## 6. Baza i matrica pristupa

`app.institution_live_sessions`, `app.institution_live_session_counts` (ZD401 bez sesije, ZD403 za račun koji nije potvrđeni administrator) i `app.operator_live_sessions`, `app.operator_live_session_counts` (samo ZD401) izvršava samo `ductus_app`; pomoćne funkcije `identity.live_session*` samo vlasnik `ductus_identity`. Retci su u `db/main/tests/030-institution-access-matrix.sql`, a uloge, stranice, kursor, tuđa ustanova i završene sesije u `db/main/tests/311-operator-sessions-live.sql`.

Poznata granica: operaterske funkcije u bazi provjeravaju samo prijavljenog pozivatelja, kao `app.pilot_metrics`; da ih zove samo operater jamči poslužitelj (montirane su samo iza koraka 8). Uži pristup u bazi traži račun operatera u bazi (D-172).
