# Uloge rečenica predanog rada v1

**Status: ugovor zadatka RAZ-4-ULOGE-UGOVOR-SRV** (`Risk: critical`). Izvor je prijedlog na Ductus#2077 (c.7926643672) i nalog c.7944280671. Ugovor je aditivan: jedna nova ruta i jedan novi kod greške, bez migracije. API 1.429.0.

Ruta je ugovorena, ali još nije montirana: na popisu je `CONTRACT_ONLY` dok je ne montira RAZ-4-ULOGE-SRV. Dotad je na stvarnom poslužitelju 404.

Kod:

- ruta `server/contracts/routes/sentence-roles.ts` (`work.sentence-roles.get`), vektori `server/contracts/vectors/work.sentence-roles.get.json`;
- test ugovora `server/contracts/sentence-roles.test.ts`, veza s modelom `tests/contracts/sentence-roles-model.test.ts`;
- lažni dev server `packages/test-fakes/dev-server/sentence-roles-routes.ts`.

## Ruta

| Ruta                                            | Operacija                 | Tijelo | Odgovor |
| ----------------------------------------------- | ------------------------- | ------ | ------- |
| `GET /api/v1/works/{documentId}/sentence-roles` | `work.sentence-roles.get` | nema   | 200     |

Odgovor 200 je zatvoren objekt `{ revision, modelVersion, sentences }`:

- `revision`: predana revizija čije su rečenice pročitane;
- `modelVersion`: verzija modela koji je odgovorio, npr. `raz-uloge-v1`;
- `sentences`: rečenice redom u dokumentu, svaka `{ block, start, end, role }`. `block` je redni broj tekstnog bloka od 0. `start` i `end` broje kodne točke bloka; `end` nije uključen i veći je od `start`. Rad bez ijedne rečenice daje prazan popis.

`role` je jedna od devet šifri, redom oznaka modela: `thesis`, `definition`, `method`, `result`, `claim_with_source`, `claim_without_source`, `limitation`, `conclusion`, `other`. Rečenica naslova uvijek je `other`.

Shema ne može izraziti da je `end` veći od `start` ni da su rečenice poredane i bez preklapanja. To za vektore provjerava test ugovora, a za odgovor poslužitelja osigurava rukovatelj.

Odbijanja, redom provjere:

| Status | Kod                  | Kada                                                                                                                       |
| ------ | -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 401    | `unauthorized`       | nema žive sesije                                                                                                           |
| 403    | `forbidden`          | nastavnik nije potvrdio drugi faktor kad ga ustanova traži (`second_factor_required`, zajedničko svim nastavničkim rutama) |
| 404    | `not_found`          | student vlasnik rada, nastavnik drugog kolegija, druga ustanova, nepostojeći i neispravan rad (jedan odgovor, C-23)        |
| 409    | `work_not_submitted` | rad nema žive predaje (nije predan ili je predaja povučena)                                                                |
| 409    | `model_not_released` | rad je predan, ali nijedan model nije prošao prag za puštanje; klijent tada ne prikazuje uloge                             |
| 503    | `unavailable`        | baza nije dostupna ili tekst ne odgovara svom sažetku                                                                      |

`model_not_released` je novi kod, s ključem `errors.modelNotReleased`. Dok nijedan model nije pušten, tako odgovara svaki predani rad.

## Granice (PRODUCT §5)

- Odgovor nema teksta rada, zbroja, udjela, vjerojatnosti ni pouzdanosti. Nema ni polja za ocjenu, odluku ili autorstvo.
- Uloga je nepouzdana pomoć pri čitanju i ne ulazi u ocjenu, predaju ni izvoz.

## Otvoreno

- **PRODUCT §5 pravilo 5** kaže da student vidi isto što i nastavnik vidi o njegovu radu. Po nalogu je pristup `course_teacher`, pa student vlasnik dobiva 404, kao i kod `work.review-flags.get`. Vlasnik treba odlučiti vidi li i student uloge prije nego što se ruta uključi stvarnim korisnicima.
- Model `raz-uloge-v1` ne prelazi prag (kappa 0,349, prag 0,7; mjerenje u c.7926643672), pa nije pušten.
