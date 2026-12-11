# Žive sesije v1: pregled za operatera i administratora ustanove

SRV-OP-SESIJE-UZIVO `op-sesije-uzivo`, `Risk: critical`. Nalog vlasnika od 3. 12. 2026. (Ductus#2063, c.7380363203): živi pregled sesija za operatera. Ugovor je aditivan: dvije nove rute GET, nijedna postojeća se ne mijenja. Verzija API-ja je 1.224.0.

## 1. Rute

Nalog traži jednu rutu `operator.sessions.live`, a prava „operater vidi sve ustanove, administrator ustanove samo svoju”. Operatera na putanjama `/api/v1/ops` određuje korak 8 cjevovoda (popis operatera na poslužitelju i potvrđeni drugi faktor), a koraci 3 i 8 administratoru ustanove tu putanju zatvaraju. Uz to i sama baza provjerava operatera (operaterska provjera u RPC-u, §6). Zato isti odgovor ima dvoja vrata:

| Ruta                            | Putanja                             | Tko                                                               | Opseg                  |
| ------------------------------- | ----------------------------------- | ----------------------------------------------------------------- | ---------------------- |
| `ops.sessions-live.get`         | `/api/v1/ops/sessions/live`         | operater (korak 3: mreža; korak 8: popis operatera, drugi faktor) | sve ustanove           |
| `institution.sessions-live.get` | `/api/v1/institution/sessions/live` | potvrđeni administrator ustanove (odlučuje baza); svi ostali 403  | samo vlastita ustanova |

Imena slijede pravilo `<područje>.<ime>.<metoda>` iz `server/contracts/schema`. Dok poslužitelj nema popis operatera (`NO_OPERATORS` u `server.ts`), operaterska vrata su zatvorena (403), kao i ostale operaterske rute.

## 2. Što je živa sesija

Stanje `active` iz `identity.session_state` (migracija `20261116180000`): sesija nije zatvorena, nije istekla i viđena je u zadnja 2 sata; isti uvjet kao `app.current_actor`. Čita se `identity.session` (migracija `20261221460000_operator_sessions_live.sql`). Uvjet je u bazi napisan ponovno, jer `identity.session_state` čita jednu sesiju i samo za administratora; `311-operator-sessions-live.sql` nad svim sesijama ustanove provjerava da je `session_state` `active` točno za sesije koje pregled navodi, pa promjena jednog od njih ruši test. Metrika `active_sessions` (`server/metrics`) zasad nema pisca, pa broj dolazi iz iste tablice istim uvjetom.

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

Uz to čitanje ostavlja zapise radnji `sessions_viewed` (`docs/contracts/action-log-v1.md`): jedan za samo čitanje (predmet `institution` za administratora, bez predmeta za operatera) i po jedan za svaki drugi račun čije je sesije stranica pokazala (predmet `account`, ID računa; jedan po računu, ne po sesiji, a račun koji čita ne dobiva svoj). Tako račun u vlastitom pogledu zapisa vidi da je netko pogledao njegove sesije. Zapisi s predmetom `account` ne ulaze u pogled ustanove. Svi zapisi jednog čitanja imaju isti `requestId` i istu oznaku uređaja onoga tko čita. Zapisi jednog poslužitelja upisuju se jedan za drugim, a svaki čeka upis prije sebe najviše `ACTION_RECORD_QUEUE_WAIT_MS` (25 s), računajući od početka tog upisa, pa jedno čitanje drži jednu vezu bazena dnevnika. Pri gašenju poslužitelj prije zatvaranja baza upisuje zapise koji još čekaju, najviše `ACTION_RECORD_DRAIN_MS` (5 s). Poznata granica: puna stranica znači do 101 zapis po čitanju.

## 6. Baza i matrica pristupa

`app.institution_live_sessions`, `app.institution_live_session_counts` (ZD401 bez sesije, ZD403 za račun koji nije potvrđeni administrator) i `app.operator_live_sessions`, `app.operator_live_session_counts` (ZD401 bez sesije, ZD403 za račun koji nema neopozvan redak u `identity.platform_operator`) izvršava samo `ductus_app`; pomoćne funkcije `identity.live_session*` samo vlasnik `ductus_identity`. Retci su u `db/main/tests/030-institution-access-matrix.sql`, a uloge, stranice, kursor, tuđa ustanova i završene sesije u `db/main/tests/311-operator-sessions-live.sql`.

Operatera u bazi bilježi nova tablica `identity.platform_operator` (račun i ustanova, `created_at`, `revoked_at`): RLS je prisiljen, čita je samo vlasnik `ductus_identity` kroz provjeru u funkciji, a ne piše je nijedna uloga aplikacije, ni vlasnik; samo vlasnik platforme izvan aplikacije, kao superuser (isti obrazac kao `identity.app_admin`, V-7). Redak u njoj mora pratiti popis operatera na poslužitelju (DAN-1092-1); dok je prazna, operaterska vrata odbijaju i u bazi.

Poznata granica: je li operater zasebna vrsta računa ostaje otvoreno (D-305, D-172). Tablica veže operatera na postojeći račun (AAI), kao i popis na poslužitelju; ako vlasnik odluči drukčije, mijenja se samo tablica i jedna provjera.
