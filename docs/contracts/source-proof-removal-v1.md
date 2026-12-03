# Uklanjanje potvrde izvora v1

**Status: ugovor zadatka SRV-ED-IZVOR-POTVRDA-UKLONI** (`srv-ed-izvor-potvrda-ukloni`, `Risk: critical`). Izvor je nalog na Ductus#2063 (c.7379938328): serverski dio za ED-CIJELI, stavka C-40 iz `docs/nalazi/paritet-editor-3.md` (WEB grana `ed/cijeli-editor`) i iz lab BLOK-a c.7345805273 („removing a confirmation”). Ugovor je aditivan: nova ruta, nijedna postojeća ruta ni polje se ne mijenja. API 1.219.0.

Kod:

- migracija `db/main/migrations/20261221380000_izvor_potvrda_ukloni.sql`;
- pgTAP `db/main/tests/160-source-proof-access.sql` (odjeljak 9b), redci u `030-institution-access-matrix.sql` (1h) i `205-teacher-source-guidance.sql` (proofCount);
- ruta `server/contracts/routes/source-proofs.ts` (`student.source-proof.delete`), vektori `server/contracts/vectors/student.source-proof.delete.json`;
- priključak baze `server/database/source-proofs/` (`remove`), HTTP rub `server/http/source-proofs/`;
- lažni dev server `packages/test-fakes/dev-server/student-routes.ts`.

## Ruta

| Ruta                                                                                    | Operacija                     | Tijelo | Odgovor |
| --------------------------------------------------------------------------------------- | ----------------------------- | ------ | ------- |
| `DELETE /api/v1/student/assignments/{assignmentId}/sources/{sourceId}/proofs/{proofId}` | `student.source-proof.delete` | prazno | 204     |

- Uklanja jednu potvrdu (priloženi isječak) jednog izvora vlastitog rada. Izvor i njegove ostale potvrde ostaju. Brisanje cijelog izvora i dalje je `student.work-sources.delete`.
- Potvrda se uvijek imenuje radom, izvorom i ID-om zajedno, kao pri čitanju slike.
- Odbijanja: bez žive sesije 401; tuđi rad, izvor koji nije u radu, potvrda drugog izvora, već uklonjena potvrda, nepoznat ili neispravan ID: 404 (jedan odgovor za svako odbijanje, C-23). Čuvari mutacije (Origin, Sec-Fetch-Site, tijelo) kao na ostalim rutama. Neočekivana pogreška: 503.
- Uklanja samo student rada. Nastavnik, mentor i drugi čitatelji rada potvrdu samo čitaju (`teacher.source-proofs.get`); za njih je uklanjanje 404.

## Meko brisanje i trag u evidenciji

- `institution.source_proof` dobiva stupac `removed_at`. Uklonjena potvrda ostaje u tablici, ali se više nigdje ne čita: ni u `source_proofs` (student i čitatelj), ni u `read_source_proof_image`, ni u `proofCount` nastavničkog pregleda izvora (`app.teacher_source_guidance`).
- Svako uklanjanje upisuje jedan redak u `audit.source_proof_removal_event`: ustanova, rad, student, izvor, ID potvrde, hash njezinih bajtova i vrijeme. Stranica, bilješka i bajtovi ne ulaze u trag. Tablica je samo za dodavanje (UPDATE, DELETE i TRUNCATE odbija `audit.reject_change`), s prisilnim RLS-om; nijedna uloga osim vlasnika je ne čita.
- Trag nema strani ključ na potvrdu, pa brisanje cijelog izvora (koje i dalje briše njegove potvrde, uklonjene ili ne) trag ne dira.
- Potvrda nije evidencija rada: izvan je dokumenta i njegova hasha, pa uklanjanje ne mijenja lanac evidencije.

## Granice

- Granica od 200 potvrda po radu broji samo potvrde koje se još čitaju. Granica od 100 MiB broji i uklonjene, jer njihovi bajtovi ostaju; uklanjanje i ponovno dodavanje ne može rasti preko nje.
- Ponovno uklanjanje iste potvrde je 404, kao za potvrdu koja nikad nije postojala.

## Pretpostavke

- Uklanjanje je dopušteno pod istim uvjetom kao dodavanje (`institution.work_source_access = 'student'`), pa i nakon predaje, kao i dodavanje. Nastavnik koji je potvrdu već pročitao vidi u tragu da je uklonjena; prikaz traga u sučelju nije dio ovog ugovora.
- Vraćanje uklonjene potvrde nema rute; red ostaje u tablici, pa je vraćanje moguće kasnijim zadatkom bez gubitka podataka.
