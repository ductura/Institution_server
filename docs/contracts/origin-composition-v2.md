# Sastav podrijetla v2: sedma vrsta `unknown_input` i upis promjena

**Status: ugovor zadatka NF-ORIG-SEDMA-VRSTA** (`origin-composition-unknown-input`, `Risk: critical`). Nalog orkestratora: Ductus#2071 (c.7664131524), „nakon F4”. Polazište: ORIG-VRSTA-SRV (Daniel 9. 12. 2026.) uveo je vrstu `unknown_input` samo u rasponima i najavio da „posebna sedma vrsta u udjelima dolazi tek nakon F4” ([origin-segments-v1.md](origin-segments-v1.md)). Ugovor je aditivan: sedam novih ruta, nijedna postojeća ruta ni oblik odgovora se ne mijenja. API 1.328.0.

Kod:

- migracija `db/main/migrations/20261223390000_origin_change_unknown_input.sql`;
- pgTAP `db/main/tests/354-origin-unknown-input.sql`, redci u `030-institution-access-matrix.sql`;
- rute u `server/contracts/routes/origin-composition.ts` i `origin-thresholds.ts`, vektori `server/contracts/vectors/work.origin-composition-second.get.json`, `work.origin-changes.post.json`, `work.origin-change-explanation.post.json`, `institution.origin-thresholds-second.get.json`, `institution.origin-threshold-second.put.json`, `institution.origin-threshold-second.delete.json`, `work.origin-thresholds-second.get.json`;
- priključci baze `server/database/origin-kind/`, `server/database/faculty-thresholds/`; HTTP rub `server/http/origin-composition/` i `server/http/faculty-thresholds/` (već montirani u `server/server.ts`);
- lažni dev server `packages/test-fakes/dev-server/origin-routes.ts` i `faculty-threshold-routes.ts`.

## Zašto nova verzija

`work.origin-composition.get` obećava „uvijek svih šest vrsta ovim redom” (`minItems`/`maxItems` 6, zatvoren popis `kind`), a pragovi isto. Sedma vrijednost zatvorenog popisa postojeće rute lomi klijente v1 (`contracts:breaking`), a nova obvezna stavka u nizu također. Zato sedma vrsta ima zasebne rute druge verzije: nova ruta je minor. Identifikator rute ne smije imati znamenke (`server/contracts/check.ts`), pa nosi riječ `second`, a putanja `v2` (kao [faculty-exam-terms-v2.md](faculty-exam-terms-v2.md)).

## Načela

- Udio kaže **odakle je tekst došao, nikad tko ga je napisao**. Nema modela, klasifikatora, ocjene ni rangiranja; prikaz ostaje uz napomenu „nije dokaz autorstva” (C-6, P-1). Ništa se ne zbraja preko vrsta u „udio asistenta” (D-260).
- `unknown_input`: tekst čiji izvor nije potvrđen kao tipkanje, lijepljenje, uvoz ni asistent. Zatvoren popis v2, ovim redom: `typed`, `assistant_inserted`, `assistant_match`, `imported_file`, `pasted_known`, `pasted_unknown`, `unknown_input`.
- **v1 ostaje bajt-isti po obliku.** U v1 se promjena vrste `unknown_input` broji kao `pasted_unknown`. Klijent koji zna šest vrsta tako je čita kao neobjašnjeno lijepljenje, a nikad kao `typed`. Isto pravilo već vrijedi za raspone (ORIG-VRSTA-SRV). Osnovica (`basis`) je u obje verzije ista: sve zabilježene promjene rada.
- Isti odgovor za studenta vlasnika i za čitatelje rada (nastavnik kolegija, nastavnik seminarske grupe, mentor), kroz `app.origin_work_access` (C-23). Tuđe, nepoznato i neispravno je isti 404.
- Nema teksta, tipke, vremena, brzine ni izvedene mjere. Nova ruta upisa ne uvodi provjeru vremena: D-316 vrijedi samo za raspone.

## Rute

| Ruta                                                         | Operacija                                    | Pristup                   | Tijelo                             | Odgovor |
| ------------------------------------------------------------ | -------------------------------------------- | ------------------------- | ---------------------------------- | ------- |
| `GET /api/v1/works/{documentId}/origin-composition/v2`       | `work.origin-composition-second.get`         | `owner_or_course_teacher` | —                                  | 200     |
| `POST /api/v1/works/{documentId}/origin-changes`             | `work.origin-changes.post`                   | `student_owner`           | `{ kind, characters }`             | 201     |
| `POST /api/v1/works/{documentId}/origin-changes/explanation` | `work.origin-change-explanation.post`        | `student_owner`           | `{ changeId }`                     | 200     |
| `GET /api/v1/institution/origin-thresholds-v2`               | `institution.origin-thresholds-second.get`   | `institution_admin`       | —                                  | 200     |
| `PUT /api/v1/institution/origin-thresholds-v2/{origin}`      | `institution.origin-threshold-second.put`    | `institution_admin`       | `{ thresholdPercent, strictness }` | 200     |
| `DELETE /api/v1/institution/origin-thresholds-v2/{origin}`   | `institution.origin-threshold-second.delete` | `institution_admin`       | —                                  | 204     |
| `GET /api/v1/works/{documentId}/origin-thresholds/v2`        | `work.origin-thresholds-second.get`          | `owner_or_course_teacher` | —                                  | 200     |

Popis pragova ustanove ima putanju `origin-thresholds-v2`, jer bi se `/origin-thresholds/v2` preklapao s `/origin-thresholds/{origin}`.

### `work.origin-composition-second.get`

```
200 {
  parts: [ { kind, percent, characters, changes } ],   // točno 7, redom popisa v2
  basis: { characters, changes }                         // sve zabilježene promjene rada
}
```

`percent` je `round(100 * characters / basis.characters, 1)`, a 0 dok je osnovica 0. Polja `characters`, `changes` i `basis` su obvezna (nova ruta nema starih klijenata). Greške: 401, 404, 503.

### `work.origin-changes.post` (granica SRV-0910)

Student vlasnik bilježi jednu promjenu podrijetla, točno `{ kind, characters }`. `kind` je jedna od `typed`, `assistant_inserted`, `assistant_match`, `imported_file`, `pasted_unknown`, `unknown_input`. `pasted_known` nastaje samo objašnjenjem lijepljenja. `characters` je cijeli broj od 1 do 10 000 000. Svaka promjena je novi zapis i nikad se ne prepisuje (`evidence.origin_change`, samo dodavanje). Odgovor 201 `{ changeId }`, a `work.origin-segments.post` uz taj `changeId` veže raspon (`pasted_known` samo uz objašnjenu promjenu).

- 422 `invalid_input`: tijelo koje nije točno ovo (i `pasted_known`, nula znakova, nepoznat ključ).
- 404 `not_found`: svatko osim vlasnika rada (i nastavnik) te nepoznat ili neispravan rad.
- Ostalo: 401, 415, 400 `invalid_json`, 413, 408, 403 (zaštita mutacije), 503.

### `work.origin-change-explanation.post`

Student vlasnik objašnjava jedno zabilježeno lijepljenje, točno `{ changeId }`. Promjena vrste `pasted_unknown` tog rada postaje `pasted_known`, a izvorna vrsta ostaje zapisana (`original_kind`). Odgovor 200 `{ explained }`. `false` znači da se ništa nije promijenilo, jer promjena nije neobjašnjeno lijepljenje tog rada: nepoznata, tuđeg rada, već objašnjena ili druge vrste, pa i `unknown_input`. Odgovor ne kaže koji je slučaj, pa ništa ne otkriva o tuđim zapisima. Greške kao kod upisa promjene.

`unknown_input` se ne objašnjava: objašnjenje je samo za lijepljenje (P-1), a proširenje bi bilo nova odluka.

### Pragovi v2

Iste semantike kao v1 ([SRV-1111](../../server/contracts/routes/origin-thresholds.ts)): nema zadanih pragova, prag je cijeli postotak 0–100, `hard` ili `soft`. Svaka izmjena i uklanjanje bilježi se u revizijski trag u istoj transakciji. Usporedba daje jednu od tri riječi (`in_line`, `for_review`, `exceeded`) s `measuredPercent` (X) i `thresholdPercent` (Y), a `in_line` je uvijek X ≤ Y. Razlika je samo popis vrsta:

- v2 popis i usporedba u ugovoru znaju sedam vrsta, a v1 šest.
- X je u obje verzije udio iz `work.origin-composition-second.get`.

### Dvije vrste nemaju prag (D-343, D-345)

Od 24. 12. 2026. ustanova ne može imati prag za dvije vrste (Daniel, Ductus#2083 c.8040971477 i c.8042319412; plan napada Ductus#2093):

- `unknown_input` (D-343): istu vrstu daju mobilna tipkovnica, mrtva tipka i diktiranje uređaja, pa bi se prag računao protiv načina na koji netko piše.
- `typed` (D-345): prag javlja samo kad je nečega previše, pa bi oznaku dobio student koji je sve napisao u Ducturi.

Udio obiju vrsta u sastavu ostaje kakav je bio, isti za studenta i nastavnika. Za `typed` pravilo vrijedi u obje verzije ruta, a v1 `unknown_input` ionako ne poznaje.

- `PUT` je 422 `invalid_input` za svaku vrijednost, i kad je prag od prije upisan. Odluku donosi baza iza provjere uloge, pa je onaj tko ne smije pisati i dalje 403. Poslužitelj ne odgovara uspjehom na prag koji nije zapisao.
- `DELETE` ostaje 204: prag od prije može se ukloniti, uz zapis u tragu.
- Popis i usporedba nikad ih ne vraćaju. Prag od prije ostaje zapisan zajedno s tragom, ali ga nitko ne čita. Usporedba se računa pri čitanju i nigdje se ne sprema, pa oznaka za te vrste nestaje i kod već predanih radova.
- Zatvoreni popisi ruta zadržavaju sve svoje vrste, da upit i odgovor starijeg klijenta ostanu valjani.
- **v1 usporedba** za `pasted_unknown` više ne broji nepoznat unos, pa u obje verzije daje isto stanje, X i Y. `measuredPercent` u v1 zato može biti manji od udjela `pasted_unknown` u v1 sastavu, gdje je nepoznat unos i dalje pribrojen. Do D-343 X u v1 bio je jednak udjelu iz v1 sastava, pa je prag na lijepljenje brojio i tekst koji nije zalijepljen.

## Pohrana

Migracija `20261223390000_origin_change_unknown_input.sql`:

- provjera vrste u `evidence.origin_change`, `institution.origin_threshold` i `audit.origin_threshold_event` proširena je na `unknown_input`. Postojeći retci ostaju valjani.
- `app.work_origin_record`, `app.origin_threshold_put` i `app.origin_threshold_clear` primaju `unknown_input`; potpis, vlasnik i prava su nepromijenjeni. `pasted_known` je i dalje ZD422 pri upisu.
- `app.origin_composition_of` (v1) broji `unknown_input` kao `pasted_unknown`; `app.origin_thresholds_read` (v1) izostavlja `unknown_input`. `app.work_origin_threshold_status` (v1) je nepromijenjen: spaja šest vrsta sastava v1, pa prag `unknown_input` u njemu ne nastaje.
- nove funkcije: `app.origin_composition_v2_of` (vlasnik `ductus_evidence`, izvršava samo `ductus_identity`), `app.work_origin_composition_v2`, `app.origin_thresholds_read_v2` i `app.work_origin_threshold_status_v2` (vlasnik `ductus_identity`, izvršava samo `ductus_app`). Sve su SECURITY DEFINER s praznim `search_path`. Pristup je isti kao u prvoj verziji: `app.origin_work_access` za rad, `app.origin_threshold_admin` za pragove.

Migracija `20261227650000_origin_threshold_kinds_without_one.sql` (D-343, D-345): `app.origin_threshold_put` odbija `typed` i `unknown_input` (ZD422), `app.origin_thresholds_read`, `app.origin_thresholds_read_v2` i `app.work_origin_threshold_status_v2` ih izostavljaju, a `app.work_origin_threshold_status` uz to čita sastav v2. Ograničenje `origin_threshold_kinds_without_one` na `institution.origin_threshold` je `NOT VALID` i tako mora ostati, jer bi `VALIDATE` pao na retku od prije. `audit.origin_threshold_event` i dalje dopušta te vrste, da se uklanjanje može zapisati. Prava su nepromijenjena.

## Usklađivanje WEB-a

WEB (`ductura/Institution_front_web_chrome`) prelazi na nove rute zasebnim zadatkom, nakon izvatka ugovora (`izvadak-ugovora.mjs --out src/client <op…>`) sa sedam operacija iz tablice. Dok to ne napravi, v1 prikaz ostaje ispravan: `unknown_input` čita kao neobjašnjeno lijepljenje. Karta podrijetla i dalje čita raspone s `unknownInput: true`.

## Poznate granice

- Promjena podrijetla je ono što je klijent zabilježio, kao i u SRV-0910: poslužitelj provjerava oblik, vlasništvo i granice, ali ne uspoređuje promjenu s tekstom revizije.
- Provjera fizičke mogućnosti iz D-316 vrijedi samo za raspone. Na promjene se ne primjenjuje, jer bi to bila šira upotreba vremena, a ona traži novu odluku.
- Retci `unknown_input` u rasponima i u promjenama nisu povezani: raspon `unknown_input` i dalje ne nosi `changeId` (422 na žici).

Migracija `20261229270000_submission_origin_rules.sql` (R-155, API 1.514.0): klik na predaju u istoj transakciji sprema pragove koji tada vrijede (`evidence.submission_request_origin_rules`), i poslije se ne mijenjaju. Obje verzije usporedbe čitaju `app.work_origin_comparison` i u polju `rules` kažu po kojim se pravilima uspoređuje: `current`, `submission` ili `unknown`. Za ranije predane radove skup se vraća iz `audit.origin_threshold_event` samo ako je trag potpun i jasan; inače je `unknown` i usporedba je prazna.

Migracija `20261231200000_course_origin_kinds.sql` (R-122): nastavnik kolegija može suziti koje se vrste uspoređuju (`institution.course_origin_kinds`, trag `audit.course_origin_kinds_event`; rute `teacher.course-origin-threshold-kinds.get` i `.put`).

- Kolegij bez retka nije ništa suzio (`kinds: null`); prazan popis znači da se ne uspoređuje nijedna vrsta.
- Popis ne postavlja prag: vrsta bez praga fakulteta ne uspoređuje se ni kad je na popisu. `typed` i `unknown_input` ne mogu biti na popisu.
- Vrsta izvan popisa izostaje iz usporedbe jednako studentu i nastavniku. Izmjereni udjeli u sastavu rada ostaju vidljivi.
- Klik na predaju sprema pragove već sužene popisom kolegija, pa kasnija promjena popisa ne mijenja predani rad; `changedSince` tada kaže da danas vrijedi drugo.
