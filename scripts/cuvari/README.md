# scripts/cuvari

`pnpm cuvari` pokreće provjere koje padaju zbog tuđe datoteke, a ne zbog one koju mijenjaš: dva PR-a su svaki za sebe zeleni, a zajedno ruše `main`. Pokreni je prije svakog pusha. Bez baze traje oko četvrt minute.

Popis čuvara je samo u [guards.ts](guards.ts); svaki ima ime, čest uzrok pada i naredbu. Novi se dodaje ondje, uz test u [cuvari.test.ts](cuvari.test.ts).

| Ishod           | Značenje                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------- |
| `PROLAZ`        | provjera je izvedena i ne nalazi ništa                                                              |
| `PAD`           | provjera je pala; ispod su čest uzrok i ispis, a naredba izlazi s 1                                 |
| `NIJE IZVEDENO` | nema baze, GitHub ne odgovara ili nema `origin/main`; to nije prolaz, a izlazni kod ostaje kakav je |

- **Spoj s mainom.** Naredba dohvaća `origin/main` i upozorava kad ga grana nema. Pad koji nastaje tek spojem vidi se kad `main` spojiš u privremenu granu i ondje je pokreneš; tu granu ne guraj.
- **Baza.** Test odjave nad pravom bazom (T5) izvodi se samo kad lokalna baza (`DATABASE_URL`, inače 127.0.0.1:54329) ima točno migracije ove grane.
- **Popis ruta u testu odjave.** `tests/unit/logout-routes.test.ts` izvodi ga iz ugovora: svaka ruta s 401 je u `SESSION_ROUTES` ili ima zapisan razlog. T5 je nepromijenjen i ostaje dokaz nad montiranim rutama.
- **Otvoreni PR-ovi.** Sudar je isti broj migracije iste baze pod drugim imenom datoteke. Ista datoteka u dva PR-a (grana na grani, vlak) nije sudar. PR iste grane se preskače.
