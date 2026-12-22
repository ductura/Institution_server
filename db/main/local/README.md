# db/main/local

Provizija i lokalni podaci glavne baze, samo za lokalni stog i CI, nikad za produkciju (S-0.14, DAN-727). SQL datoteke su doslovna kopija Ductus `db/local/*.sql` na `d52a92c3a108f3f0ec9c3639188a2ea669bba582`; komentari u njima zato još navode Ductus putanje (`db/local`, `scripts/db/*.mjs`, `db/migrations`).

- `migrator.sql` (S-0.13): uloga `ductus_migrator` i grupne uloge prije prve migracije.
- `app-login.sql`, `worker-login.sql`, `auth-login.sql`: po jedna prijava, član točno jedne grupne uloge. Samo `app-login.sql` ima lozinku u repou (`ductus-app-local-only`); ostale je dobivaju iz okoline. Sve odbijaju TCP vezu.
- `seed.sql`, `demo-k3.sql`, `provision-demo-teacher.sql`, `evidence-signing-key.sql`: izmišljene ustanove i demo podaci.
  Nazivi kolegija i tekstovi seeda promijenjeni su (BEZ-IZMISLJENO-SRV, 13. 12. 2026.): lokalna baza koja je seedana prije te izmjene ne može ponovno pokrenuti seed (`create_course` prepoznaje kolegij po nazivu, a odgovor `create_assignment` nepromjenjiv je); obnovi je s `pnpm stog:dolje` pa `pnpm stog:gore` (lokalni demo podaci, bez gubitka stvarnih podataka).
- `psql-target.ts`, `demo-k3.ts`: gdje skripte pokreću psql (compose ili nativni socket) i učitavanje K-3 demo podataka. Ductus: `psql-target.mjs`, `demo-k3.mjs`. Runneri `evidence-signing-key.mjs` i `evidence-storage-domain.mjs` dolaze sa S-0.19 jer uvoze adaptere potpisa i pohrane.
- `demo-bogato.sql`, `demo-bogato.ts` (DEMO-BOGATO): bogati izmišljeni demo ustanove demo-fakultet za prezentaciju (16 kolegija, 6 studenata s prijavom i 80 bez nje, veliki kolegij s četiri grupe, ispitni rokovi, mentorstva i završni radovi). Učitava se nakon `seed.sql`: lokalno `node db/main/local/demo-bogato.ts`, na stagingu korakom 6c u `docs/STAGING.md`. Nije dio `pnpm db:seed` ni `pnpm local:up`; ponovno pokretanje dodaje samo zatvorene sesije.
- `demo-fsb.sql`, `demo-fsb.ts` (DEMO-FSB): izmišljena ustanova FSB (Fakultet strojarstva i brodogradnje, Sveučilište u Zagrebu, `aai_home_org` fsb.demo.ductus.test) za studenticu 2 (`demo-student-2`): administratorica, tri nastavnika, šest kolegija iz strojarstva i brodogradnje s zadacima, upis i mentorstvo završnog rada. Ustanova se određuje samo iz računa (matična organizacija fsb.demo.ductus.test), ne iz koda. Kontekst fakulteta (`institution.faculty_context`, IDE-F1-SRV-USTANOVE-TABLICA) je redak seeda: scope fsb.demo.ductus.test, Sveučilište u Zagrebu, Fakultet strojarstva i brodogradnje i Lekta profil `fsb-opci-akademski-rad` (paket 1.0.0, nepotvrđen), upisan operaterovom funkcijom s referencom `lokalni-seed`. Pokreće se nakon seeda: `node db/main/local/demo-fsb.ts`.
- `roles.ts`: popis uloga iz Ductusa koji provjeravaju `roles.test.ts` (SQL datoteke) i `tests/db/local-roles.integration.test.ts` (prava baza).
- `index.ts`: javno sučelje mape.

Datoteke su LF na svakom sustavu (`.gitattributes`, provjera u `scripts/db/local-files.test.ts`).
