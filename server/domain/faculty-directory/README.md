# server/domain/faculty-directory

Imenik fakulteta (FAK-1-SRV): koja sastavnica stoji iza domene matične ustanove iz AAI@EduHr prijave. Čisti podaci i funkcije, bez I/O-a.

- **`facultyOfHomeOrg`**: `one` (točno jedan fakultet), `several` (domena sveučilišta koju dijeli više sastavnica; ništa se ne bira) ili `unknown`.
- **`facultyUnit`**, **`FACULTY_UNITS`**: sastavnica po Lektinoj oznaci, s nazivom, sveučilištem i vlastitom domenom.
- **`UNITS_WITHOUT_HOME_ORG`**: sastavnice do kojih ne vodi nijedna domena s popisa (`zvu`).

## Izvori

- Domene: [popis matičnih ustanova](https://www.aaiedu.hr/ustanove), prepisano 23. 12. 2026. (240 redaka).
- `hrEduPersonHomeOrg` „odgovara DNS (Internet) domeni matične ustanove” i ima jednu vrijednost: [opis atributa](https://www.aaiedu.hr/sheme/atributi/person/hrEduPersonHomeOrg).
- Oznake i nazivi sastavnica: Lektin katalog (`packages/lekta/data/catalog/zagreb-catalog.json` u webu), uz ispravljene dijakritike.

## Granice

- Sastavnica bez vlastitog retka na popisu vodi se pod domenom svojeg sveučilišta. To je zaključak iz popisa, a ne navod Srca, i zato nikad ne daje jedan fakultet.
- `rrif`, `libertas`, `rit` i `bak` na popisu imaju malo drukčiji naziv od Lektina.
- `bernays.hr`, `fzs.hr`, `snz.hr` i slične domene nemaju Lektinu sastavnicu, pa su `unknown`.
- Imenik ne uključuje ustanovu i ne daje pristup; o prijavi i dalje odlučuje `identity.open_session`.
