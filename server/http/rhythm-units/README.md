# Prekidač fakulteta za ritam pisanja (HTTP)

Dvije rute RITAM-ROK-SRV, dio B (odluka D-338), nad portom `server/database/rhythm-units`, obje na `/api/v1/institution/admin/input-rhythm`:

- `GET` (`institution.admin-rhythm-units.get`): administrator ustanove vidi za svaku sastavnicu smije li se ritam bilježiti, tko je to zadnji promijenio i kada.
- `PUT` (`institution.admin-rhythm-unit.put`): uključuje ili isključuje jednu sastavnicu, `{unitId, enabled}`.

`unitId: null` je redak za kolegije koje izvodi samo sveučilište, za one kojima fakultet nije određen i za mentorske radove na sveučilištu s više fakulteta. Ustanova koja je jedan fakultet tog retka nema (422).

Isključeno vrijedi iznad prekidača kolegija i zadatka: ništa se ne bilježi i ništa se ne prikazuje, ni studentu ni nastavniku, a ranije zabilježeno se ne briše. Uključeno odluku prepušta nastavniku. Student i nastavnik na svojim rutama tada vide `offByFaculty` i vrijeme promjene, ali ne i koji je administrator to učinio. Upis ulazi u admin trag kao `change_institution_settings`, a tko je što promijenio u `audit.input_rhythm_unit_event`.
