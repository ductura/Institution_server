# AI razine fakulteta v1

**Status: novi sloj baze, bez rute.** AI-RAZINE-FAKULTET-SRV, `Risk: critical`. Izvor: Danielova odluka od 18. 12. 2026. da fakultet sam definira svoje AI razine i orkestratorov nalog s potvrdom pitanja P1–P4 od 20. 12. 2026.

Zadatak ide u tri koraka, svaki u svom PR-u:

1. **AI-RAZINE-FAKULTET-SRV (ovaj dokument):** tablica, trag promjena, RPC-ovi i pgTAP.
2. **AI-RAZINE-FAKULTET-RUTE-SRV:** HTTP rute, port i zapis u dnevnik radnji administratora.
3. **AI-RAZINE-KOLEGIJ-SRV:** kolegij bira razinu pri stvaranju, na sva tri puta stvaranja.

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

Oblik HTTP odgovora (camelCase, isti nazivi polja) određuje drugi korak, uz ovaj niz kao izvor.

## 5. Pristup i RLS

- `institution.ai_level` i `audit.ai_level_event` imaju forsirani RLS. Vlasnik je `ductus_identity`, a jedina politika je vlasnikova. `ductus_app` i `ductus_auth` nemaju nijedno pravo na tablice; aplikacija ih doseže samo kroz četiri RPC-a.
- Pomoćne funkcije (`ai_level_actor`, `ai_level_admin_write`, `ai_level_template`, `is_level_description`, `is_distinct_set`) privatne su vlasniku.
- Ćelije su u `421-faculty-ai-level.sql`. Retci su u `002-matrix-coverage.sql` i `030-institution-access-matrix.sql`.

## 6. Izvan ovog koraka

- HTTP rute i dnevnik administratora (drugi korak).
- Izbor razine pri stvaranju kolegija, stupac na kolegiju i prikaz postojećih kolegija kao razine predloška (treći korak).
- Promjena razine postojećeg kolegija: zaseban zadatak (P1 b).
- Provedba zastavica Lekte i AI teksta uz deklaraciju: zaseban zadatak.
- Sužavanje kolegija razinom (AI-RAZINA-SUZI-KOLEGIJ-SRV) ovisi o trećem koraku.
