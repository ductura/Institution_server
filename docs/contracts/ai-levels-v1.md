# AI razine fakulteta v1

**Status: sva tri koraka su spojena; treći korak (§7) uz vlasnikove odluke D1 i D2 od 20. 12. 2026.** AI-RAZINE-FAKULTET-SRV, AI-RAZINE-FAKULTET-RUTE-SRV i AI-RAZINE-KOLEGIJ-SRV, `Risk: critical`. Izvor: Danielova odluka od 18. 12. 2026. da fakultet sam definira svoje AI razine i orkestratorov nalog s potvrdom pitanja P1–P4 od 20. 12. 2026.

Zadatak ide u tri koraka, svaki u svom PR-u:

1. **AI-RAZINE-FAKULTET-SRV:** tablica, trag promjena, RPC-ovi i pgTAP (§1–§5).
2. **AI-RAZINE-FAKULTET-RUTE-SRV:** HTTP rute, port i zapis u dnevnik radnji administratora. Opis je u §8.
3. **AI-RAZINE-KOLEGIJ-SRV:** kolegij bira razinu pri stvaranju, na sva tri puta stvaranja. Opis je u §7.

Migracija: `db/main/migrations/20261226100000_faculty_ai_level.sql`. Testovi: `db/main/tests/421-faculty-ai-level.sql`.

## 1. Što je razina

Razina je imenovano preslikavanje na pravila koja sustav već provodi:

- jedno pravilo AI pomoći (`ai_policy`: `prohibited`, `partially_allowed` ili `encouraged`);
- po izboru podskup kataloga svrha (`ai_purposes`, katalog verzije 2, `server/domain/assistant/purpose-catalog.ts`). `NULL` znači da razina ne sužava svrhe, nego ih određuje zadatak.

Razina ima i tri zastavice:

- `lekta_allowed`: Lekta je dopuštena;
- `ai_text_with_declaration`: AI tekst je dopušten uz deklaraciju;
- `declaration_required`: deklaracija je obvezna.

U ovom koraku zastavice su **samo opis** i ništa ih ne provodi (P4). `declaration_required` će u trećem koraku biti zadana vrijednost novih zadataka. Prijedlog asistenta i dalje se izvodi iz `ai_policy` i svrha. Provedba zastavica je zaseban zadatak.

Uz to razina ima ključ, naziv i opis za studente na hrvatskom i engleskom te redni broj.

**D-175 ostaje na snazi.** Razine fakulteta su skup iz kojeg kolegij bira. Pravilo fakulteta po vrsti rada (`faculty_work_rule`) i dalje ne ograničava kolegij.

## 2. Zadani predložak

Dok ustanova nema nijednu vlastitu razinu, vrijedi predložak tri sadašnja pravila. Predložak se ne sprema dok administrator prvi put ne zapiše nešto. Prvo pisanje administratora (dodavanje, preimenovanje ili povlačenje) najprije spremi predložak, pa tek onda svoju promjenu. Tako predložak ostaje vidljiv i promjenjiv kao i svaka druga razina.

| Ključ               | Naziv (hr)                       | `ai_policy`         | Svrhe  | Lekta | AI tekst uz deklaraciju | Obvezna deklaracija |
| ------------------- | -------------------------------- | ------------------- | ------ | ----- | ----------------------- | ------------------- |
| `prohibited`        | AI pomoć nije dopuštena          | `prohibited`        | `NULL` | da    | ne                      | ne                  |
| `partially_allowed` | AI pomoć je djelomično dopuštena | `partially_allowed` | `NULL` | da    | ne                      | ne                  |
| `encouraged`        | AI pomoć se potiče               | `encouraged`        | `NULL` | da    | da                      | ne                  |

- Obvezna deklaracija je `ne` jer je to sadašnja zadana vrijednost zadatka (`assignment.declaration_required`, 20261214110000).
- Postojeći kolegiji ostaju na svom `ai_policy`, bez migracije podataka (P2). Treći korak ih prikazuje kao razinu predloška istog ključa.

## 3. Pravila

- **Tko čita:** potvrđeni nastavnik ili administrator ustanove s ulogom na snazi (`institution.role_in_force`). Student, nepotvrđeni nastavnik i račun bez uloge dobivaju ZD403, a bez sesije ZD401. Razine nisu sadržaj rada, nego postavka ustanove koju nastavnik treba pri stvaranju kolegija; student razinu vidi kroz svoj kolegij (treći korak).
- **Tko piše:** samo administrator vlastite ustanove s ulogom na snazi. Ustanova i autor dolaze iz sesije, nikad iz argumenta. Pisanja jedne ustanove idu jedno po jedno, pod savjetodavnom bravom.
- **Preslikavanje se nikad ne mijenja (P3).** To su pravilo, svrhe, verzija kataloga i tri zastavice. Okidač `ai_level_fixed` odbija svaku promjenu, čak i vlasnikovu. Mijenjaju se samo nazivi i opisi. Za drukčije preslikavanje administrator dodaje novu razinu i povlači staru.
- **Razina se ne briše, samo povlači.** Povučena razina ostaje u popisu s `retiredAt` i nikad se ne vraća, a njezin ključ se više ne koristi. Zadnja razina u uporabi ne može se povući (ZD409), pa kolegij uvijek ima što izabrati.
- **Ograničenja:**
  - ključ `^[a-z][a-z0-9_-]{0,39}$`, jedinstven unutar ustanove;
  - naziv je čista oznaka (`institution.is_plain_label`) od najviše 80 znakova;
  - opis ima 1–1000 znakova; prijelom retka je dopušten, drugi kontrolni i nevidljivi znakovi nisu;
  - ustanova ima najviše 32 razine.
- **Dosljednost:**
  - `prohibited` nema nijednu svrhu i ne dopušta AI tekst;
  - drugo pravilo s navedenim svrhama mora imati barem jednu;
  - svrha je iz kataloga verzije 2 i nijedna nije navedena dvaput;
  - svrhe se spremaju abecednim redom.
- **Trag:** svako pisanje ostavlja redak u `audit.ai_level_event` (`template`, `create`, `rename`, `retire`, administrator i vrijeme). Trag se samo dopisuje. Ponovljeni isti zahtjev ne mijenja ništa i ništa ne zapisuje. Iznimka je prvo pisanje na ustanovi bez spremljenih razina: i poziv koji vraća `false` tada spremi predložak i tri retka `template` u trag. Vidljivo stanje se ne mijenja.

## 4. RPC-ovi (samo `ductus_app`)

| Funkcija                                                                                                                                                            | Vraća                                                                                      | Odgovori                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `app.ai_levels()`                                                                                                                                                   | `jsonb` niz razina po rednom broju; bez spremljenih razina vraća predložak                 | ZD401, ZD403                                                                            |
| `app.ai_level_create(key, name_hr, name_en, description_hr, description_en, ai_policy, ai_purposes, lekta_allowed, ai_text_with_declaration, declaration_required)` | `true` za novu razinu; `false` kad ista razina pod tim ključem već postoji i nije povučena | ZD401, ZD403, ZD409 (drukčija razina pod tim ključem, povučen ključ, više od 32), ZD422 |
| `app.ai_level_rename(key, name_hr, name_en, description_hr, description_en)`                                                                                        | `true` kad se nešto promijenilo; `false` za iste nazive                                    | ZD401, ZD403, ZD404, ZD422                                                              |
| `app.ai_level_retire(key)`                                                                                                                                          | `true` kad je razina povučena; `false` kad već jest                                        | ZD401, ZD403, ZD404, ZD409 (zadnja razina u uporabi)                                    |

Nevaljan unos nastavniku i studentu daje ZD403, ne ZD422, da iz odgovora ne saznaju ništa o pravilima.

Element niza iz `app.ai_levels()`:

```json
{
  "key": "partially_allowed",
  "nameHr": "AI pomoć je djelomično dopuštena",
  "nameEn": "AI help is partly allowed",
  "descriptionHr": "…",
  "descriptionEn": "…",
  "aiPolicy": "partially_allowed",
  "aiPurposes": null,
  "purposeCatalogVersion": 2,
  "lektaAllowed": true,
  "aiTextWithDeclaration": false,
  "declarationRequired": false,
  "template": true,
  "retiredAt": null
}
```

HTTP odgovor ima ista polja (§8.2).

## 5. Pristup i RLS

- `institution.ai_level` i `audit.ai_level_event` imaju forsirani RLS. Vlasnik je `ductus_identity`, a jedina politika je vlasnikova. `ductus_app` i `ductus_auth` nemaju nijedno pravo na tablice; aplikacija ih doseže samo kroz četiri RPC-a.
- Pomoćne funkcije (`ai_level_actor`, `ai_level_admin_write`, `ai_level_template`, `is_level_description`, `is_distinct_set`) privatne su vlasniku.
- Ćelije su u `421-faculty-ai-level.sql`. Retci su u `002-matrix-coverage.sql` i `030-institution-access-matrix.sql`.

## 6. Izvan prvog koraka

- HTTP rute i dnevnik administratora (drugi korak, §8).
- Izbor razine pri stvaranju kolegija, stupac na kolegiju i prikaz postojećih kolegija kao razine predloška (treći korak, §7).
- Promjena razine postojećeg kolegija: zaseban zadatak (P1 b).
- Provedba zastavica Lekte i AI teksta uz deklaraciju: zaseban zadatak.
- Sužavanje kolegija razinom (AI-RAZINA-SUZI-KOLEGIJ-SRV) ovisi o trećem koraku.

## 7. Korak 3: razina kolegija

AI-RAZINE-KOLEGIJ-SRV, `Risk: critical`. Migracija: `db/main/migrations/20261226240000_ai_level_course.sql`. Testovi: `db/main/tests/424-ai-level-course.sql` i testovi rukovatelja i portova u `server/`.

### 7.1 Vlasnikove odluke (Daniel, 20. 12. 2026., potvrđeno)

- **D1: izbor razine nije obvezan.** Sva tri puta stvaranja kolegija dobivaju neobvezno polje `aiLevelKey`. Bez njega kolegij ima samo `ai_policy` i čita se kao razina predloška istog ključa (P2), kao i svaki postojeći kolegij. Stari klijenti rade nepromijenjeno.
- **D2: razina određuje kolegij i zadanu deklaraciju.** Razina određuje `ai_policy` kolegija. Njezin `declaration_required` postaje zadana vrijednost `declaration_required` **novih** zadataka tog kolegija; izričita vrijednost ima prednost. Svrhe i ostale zastavice i dalje se ne provode (P4, D-175: razina ne sužava kolegij).

### 7.2 Baza

- **Stupac** `institution.course.ai_level_key text NULL`, s istim uzorkom kao ključ razine. Ključevi su jedinstveni unutar ustanove i nikad se ne koriste ponovno, pa ključ imenuje razinu i prije nego što je predložak spremljen. `NULL` znači razinu predloška ključa jednakog `ai_policy`. Postojeći retci se ne mijenjaju.
- **Tri funkcije** `institution.create_course`, `institution.teacher_open_course` i `institution.admin_create_course` dobivaju zadnji parametar `p_ai_level_key text DEFAULT NULL`. Novi parametar mijenja potpis, pa se svaka stara funkcija briše i stvara ponovno s tijelom zadnje definicije (20261224860000, 20261224870000, 20261224840000), logikom razine i istim pravima (`EXECUTE` samo `ductus_app`). Poziv sa starim argumentima radi kao prije.
- **Upotrebljiva razina.** Navedeni ključ mora imenovati razinu koja se sada smije izabrati u ustanovi pozivatelja: aktivan (nepovučen) redak `institution.ai_level` ili, dok ustanova nema nijedan spremljen redak, ključ iz `institution.ai_level_template()`. Inače ZD422. Ključ druge ustanove, nepoznat ključ, povučena razina i ključ krivog oblika daju isti ZD422.
- **Pravilo uz razinu.** `aiPolicy` u HTTP ugovoru ostaje obvezan (izmjena u neobvezno nije dopuštena kao nekompatibilna promjena zahtjeva). Kad je navedena razina, poslano pravilo mora biti pravilo razine, inače ZD422. Tako `ai_policy` kolegija uvijek dolazi iz razine.
- **Ponovljeni zahtjev.** `create_course` i `admin_create_course` za isti kolegij s drugom razinom daju ZD409, kao i za drugo pravilo. Uspoređuje se razina koju kolegij znači: kolegij bez razine i kolegij s ključem predloška svojega pravila su ista razina. Upotrebljivost razine provjerava se pri svakom pozivu, pa ponovljeni zahtjev s razinom koja je u međuvremenu povučena daje ZD422. Ishod `existing` funkcije `teacher_open_course` se ne mijenja: postojeći kolegij istog imena i godine nudi se bez obzira na razinu.
- **Redoslijed provjera.** Uloga se provjerava prije razine, pa student, nepotvrđeni nastavnik i administrator na putu nastavnika dobivaju ZD403, a bez sesije ZD401. Iz odgovora ne saznaju ništa o razinama ustanove.
- **Brava.** Izbor razine uzima zajedničku savjetodavnu bravu `ai_level:<ustanova>` (`pg_advisory_xact_lock_shared`), istu koju pisanja administratora uzimaju isključivo. Dok se kolegij stvara s nekom razinom, administrator je ne može povući ni spremiti predložak, i obrnuto.
- **Dosljednost.** Okidač `course_ai_level` na `institution.course` odbija redak čija razina nije poznata ili čije pravilo nije pravilo razine (`check_violation`), tko god piše redak. Razina se čita i kad je povučena: povlačenje ne mijenja postojeće kolegije.
- **Zadana deklaracija (D2).** Okidač `assignment_level_declaration` (`BEFORE INSERT` na `institution.assignment`) novom zadatku kolegija s razinom postavlja `declaration_required` razine. Nijedan put stvaranja zadatka danas ne postavlja tu vrijednost, pa je `false` u retku zadana vrijednost stupca; okidač mijenja samo nju, a `true` ostaje. Razine predloška imaju `declaration_required = false`, pa se za kolegij bez razine ili s razinom predloška ništa ne mijenja. Zadatak mentorstva (bez kolegija) se ne dira. Početna vrijednost nije promjena prekidača, pa ne piše redak u `audit.declaration_required_event`. Kasniju promjenu i dalje radi `set_declaration_required`.
- **Pomoćne funkcije** `course_ai_level`, `usable_ai_level_policy`, `course_ai_level_consistent` i `assignment_level_declaration` privatne su vlasniku. Nijedna ne prima ustanovu od pozivatelja (033, U1).

### 7.3 HTTP

- `institution.courses.post`, `teacher.course-openings.post` i `institution.admin-courses.post` primaju neobvezno `aiLevelKey` (`^[a-z][a-z0-9_-]{0,39}$`). Bez polja zahtjev je isti kao prije.
- Novi odgovori nisu novi statusi: nepoznata, povučena ili tuđa razina i pravilo koje nije pravilo razine su postojeći 422 `invalid_input`; druga razina u ponovljenom zahtjevu je postojeći 409 `conflict` (samo `institution.courses.post` i `institution.admin-courses.post`).
- `teacher.courses.get` za svaki kolegij daje i `aiLevelKey`: spremljeni ključ ili, kad ga nema, `aiPolicy` (ključ razine predloška). Polje je novo neobvezno polje odgovora. Ostala čitanja s pravilom kolegija (`institution.admin-course-openings.get`, pregled otvaranja godine) ostaju bez polja; to je zaseban zadatak.
- OC-53-SRV: u istom čitanju i svaki zadatak daje `aiPolicy` i `aiLevelKey`. `aiPolicy` je pravilo njegove tekuće verzije, koje smije biti uže od pravila kolegija. `aiLevelKey` je razina kolegija dok su pravila jednaka, inače razina predloška ključa jednakog pravilu zadatka. Oba su nova neobvezna polja odgovora; zadatak nema spremljenu vlastitu razinu.
- Verzija API-ja raste u minoru.

### 7.4 Testovi

- **T1** Stupac `ai_level_key` postoji, prazan je za postojeće kolegije i prima samo ključ ispravnog oblika; `ductus_app` ga čita kao i ostale stupce kolegija (pod RLS-om).
- **T2** Tri funkcije imaju novi potpis s `p_ai_level_key` zadnjim i zadanim `NULL`; starih potpisa nema; `EXECUTE` ima samo `ductus_app`; pomoćne funkcije su privatne vlasniku.
- **T3** Bez razine sva tri puta rade kao prije (i poziv s tri, odnosno četiri argumenta) i spremaju `NULL`.
- **T4** Dok ustanova nema spremljenih razina, ključ predloška prolazi na sva tri puta i sprema se.
- **T5** Nepoznat ključ, ključ krivog oblika i ključ razine druge ustanove daju ZD422 na sva tri puta i ništa ne spremaju.
- **T6** Pravilo koje nije pravilo razine daje ZD422.
- **T7** Kad administrator spremi razine: vlastita aktivna razina prolazi, povučena razina (i povučeni ključ predloška) daje ZD422, nepovučeni ključ predloška i dalje prolazi.
- **T8** Ponovljeni zahtjev: ista razina daje isti kolegij, druga razina ZD409, kolegij bez razine i ključ predloška njegova pravila su isti kolegij; `teacher_open_course` za postojeće ime daje `existing` i s drugom razinom.
- **T9** Uloga prije razine: student, nastavnik bez potvrde, administrator na putu nastavnika i poziv bez sesije dobivaju ZD403 ili ZD401 i s nepoznatom razinom.
- **T10** Okidač dosljednosti odbija izravan redak s nepoznatom razinom i s pravilom drukčijim od razine.
- **T11** D2: novi zadatak kolegija čija razina traži deklaraciju ima `declaration_required = true`; kolegij bez razine i kolegij s razinom predloška daju `false`; razina povučena nakon stvaranja kolegija i dalje daje `true`.
- **T12** Izbor razine drži zajedničku savjetodavnu bravu `ai_level:<ustanova>` do kraja transakcije.
- **T13** HTTP: tri rute primaju `aiLevelKey`, odbijaju ključ krivog oblika (422) i prosljeđuju ga portu; bez polja port dobiva `NULL`; vektori 422 i 409.
- **T14** `teacher.courses.get` daje `aiLevelKey`: spremljeni ključ ili `aiPolicy`.
- **T15** `teacher.courses.get` za zadatak s pravilom kolegija daje razinu kolegija, a za zadatak s užim pravilom razinu predloška tog pravila.

## 8. Korak 2: HTTP rute

AI-RAZINE-FAKULTET-RUTE-SRV, `Risk: critical`. Ugovor: `server/contracts/routes/ai-levels.ts`. Rukovatelj: `server/http/ai-levels.ts`. Port: `server/database/ai-levels.ts`.

### 8.1 Rute

| Metoda i putanja                                  | Operacija                          | Tko                                | RPC                   | Odgovor 200                    |
| ------------------------------------------------- | ---------------------------------- | ---------------------------------- | --------------------- | ------------------------------ |
| `GET /api/v1/institution/ai-levels`               | `institution.ai-levels.get`        | nastavnik i administrator ustanove | `app.ai_levels`       | `{ "levels": [razina, …] }`    |
| `POST /api/v1/institution/ai-levels`              | `institution.ai-levels.post`       | administrator ustanove             | `app.ai_level_create` | `{ "created": true \| false }` |
| `PUT /api/v1/institution/ai-levels/{key}`         | `institution.ai-level.put`         | administrator ustanove             | `app.ai_level_rename` | `{ "changed": true \| false }` |
| `POST /api/v1/institution/ai-levels/{key}/retire` | `institution.ai-level-retire.post` | administrator ustanove             | `app.ai_level_retire` | `{ "changed": true \| false }` |

Tko pita, određuje sesija, a tko smije, baza (§3). Značenje vrijednosti `true` i `false` je u §4.

### 8.2 Tijela

- **GET** nema parametara: svaki parametar upita daje 422. `levels` ima 1–32 razine po rednom broju, uključujući povučene. Polja razine su ona iz §4; `retiredAt` je `null` ili vrijeme u UTC-u s milisekundama.
- **POST** prima točno `key`, `nameHr`, `nameEn`, `descriptionHr`, `descriptionEn`, `aiPolicy`, `aiPurposes`, `lektaAllowed`, `aiTextWithDeclaration` i `declarationRequired`. `aiPurposes` je `null` ili popis svrha.
- **PUT** prima točno `nameHr`, `nameEn`, `descriptionHr` i `descriptionEn`. Preslikavanje se ne može poslati.
- **Povlačenje** nema tijela: svako poslano tijelo daje 413 i ništa se ne povlači.
- Tijelo je `application/json`, najviše 8 KiB, bez nepoznatih polja.

### 8.3 Odbijanja

| Status | Kod                      | Kada                                                                                                                      | Rute                  |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| 400    | `invalid_json`           | tijelo nije valjan JSON u UTF-8                                                                                           | POST, PUT             |
| 401    | `unauthorized`           | nema važeće sesije                                                                                                        | sve                   |
| 403    | `forbidden`              | uloga ne dopušta radnju                                                                                                   | sve                   |
| 404    | `not_found`              | ustanova nema razinu s tim ključem                                                                                        | PUT, povlačenje       |
| 409    | `conflict`               | drukčija ili povučena razina pod tim ključem ili više od 32 razine (POST); zadnja razina u uporabi (povlačenje)           | POST, povlačenje      |
| 413    | `body_too_large`         | tijelo je veće od 8 KiB, a kod povlačenja bilo koje tijelo                                                                | POST, PUT, povlačenje |
| 415    | `unsupported_media_type` | tijelo nije poslano kao `application/json`                                                                                | POST, PUT             |
| 422    | `invalid_input`          | parametar upita (GET), ključ krivog oblika, tijelo izvan ugovora, tekst izvan pravila iz §3 ili nedosljedno preslikavanje | sve                   |
| 503    | `unavailable`            | baza nije dostupna ili je njezin odgovor izvan ugovora; greška se bilježi, a odgovor ne nosi pojedinosti                  | sve                   |

Pisanja imaju i zajednička odbijanja za izvor zahtjeva i prijenos tijela (`MUTATION_GUARD` u `server/contracts/routes/shared.ts`).

**Znakovi u nazivima i opisima.** Nevidljive i kontrolne znakove odbija baza (ZD422). Znak NUL i nesparene surogate odbija već zajednička provjera pri čitanju tijela (`server/http/storable-body.ts`), istim 422, jer ih PostgreSQL ne može spremiti; baza se tada ne pita. Provjera ne stoji u objavljenoj shemi: `contracts:breaking` novi `pattern` na postojećem polju smatra prijelomnom promjenom. Generirani klijent zato te znakove ne odbija sam, nego dobiva 422 od poslužitelja.

**Redoslijed.** Oblik zahtjeva provjerava se prije uloge, pa krivo tijelo daje 422 i nastavniku i studentu. Pravila koja zna samo baza (dosljednost, nevidljivi znakovi) provjeravaju se nakon uloge, pa oni za njih dobivaju 403.

### 8.4 Dnevnik radnji administratora

Sva tri pisanja su u `ADMIN_TRAIL_ACTIONS` (`server/http/admin-trail.ts`) kao `change_institution_settings`. To je uz trag `audit.ai_level_event` iz §3, koji nastaje u istoj transakciji kao i promjena.

### 8.5 Lažni poslužitelj

`packages/test-fakes/dev-server/ai-level-routes.ts` odbija iste tekstove i ista nedosljedna preslikavanja kao baza: `prohibited` sa svrhom ili AI tekstom, drugo pravilo s praznim popisom svrha i svrhu navedenu dvaput (422, ništa se ne sprema). `prohibited` s praznim popisom sprema se s `aiPurposes: null`.

### 8.6 Testovi

- `server/http/ai-levels.integration.test.ts`: 415, 400, 422 (upit na GET-u, NUL i nespareni surogati) i 503, bez baze.
- `server/http/ai-levels.pg.integration.test.ts`: 200, 403, 404, 409, 413 i 422 nad stvarnim RPC-ima.
- `packages/test-fakes/dev-server/ai-level.test.ts`: pravila lažnog poslužitelja.
