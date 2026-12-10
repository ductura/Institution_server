# Pravednost prikaza evidencije prema prilagodbama

<!-- Generirano iz server/institution/work-accommodation-fairness.test.ts (fairnessReport); ne uređuj ručno. -->

Javni izvještaj zadatka NF-PRAVEDNOST (Ductus#2064). Provjerava da prikaz procesa pisanja ne šteti studentima s odobrenom prilagodbom. Svi scenariji su izmišljeni: nijedan nije stvaran student, rad ni zapis.

## Kako prikaz uzima prilagodbu u obzir

Student može uz oznaku prilagodbe navesti vrstu prilagodbe sa zatvorenog popisa. Vrste i signale koje one objašnjavaju vide samo student i nositelj rada (nastavnik kolegija ili mentor); nitko drugi, ni asistent seminarske grupe. Ne upisuje se razlog, napomena ni dijagnoza.

| Vrsta prilagodbe          | Signali koji se prikazuju kao očekivani uz prilagodbu |
| ------------------------- | ----------------------------------------------------- |
| diktiranje                | veliki umetci teksta, ravnomjeran ritam unosa         |
| čitač zaslona             | duže stanke, mnogo ispravaka                          |
| disleksija                | duže stanke, mnogo ispravaka                          |
| jezik koji nije materinji | duže stanke, mnogo ispravaka                          |

Prilagodba ne skriva i ne skraćuje evidenciju: svaki signal ostaje u prikazu, mijenja se samo opis. Lijepljenje teksta ne objašnjava nijedna vrsta.

## Izmišljeni scenariji

| Scenarij                     | Opis                                                                                    | Vrste                     | Opaženi signali                                                                                 | Izdvojeno bez prilagodbe                                                                        | Izdvojeno uz prilagodbu      |
| ---------------------------- | --------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------- |
| `sim:diktiranje`             | Izmišljena studentica diktira rad; program upisuje cijele rečenice ravnomjernim ritmom. | diktiranje                | veliki umetci teksta, ravnomjeran ritam unosa                                                   | veliki umetci teksta, ravnomjeran ritam unosa                                                   | —                            |
| `sim:citac-zaslona`          | Izmišljeni student piše uz čitač zaslona: sluša napisano, zastaje i ispravlja.          | čitač zaslona             | duže stanke, mnogo ispravaka                                                                    | duže stanke, mnogo ispravaka                                                                    | —                            |
| `sim:disleksija`             | Izmišljena studentica s disleksijom piše sporije i često ispravlja.                     | disleksija                | mnogo ispravaka, duže stanke                                                                    | mnogo ispravaka, duže stanke                                                                    | —                            |
| `sim:drugi-jezik`            | Izmišljeni student piše na jeziku koji mu nije materinji, uz duže stanke i ispravke.    | jezik koji nije materinji | duže stanke, mnogo ispravaka                                                                    | duže stanke, mnogo ispravaka                                                                    | —                            |
| `sim:vise-vrsta`             | Izmišljena studentica diktira i ima disleksiju; u rad je i zalijepila tekst.            | diktiranje, disleksija    | veliki umetci teksta, ravnomjeran ritam unosa, duže stanke, mnogo ispravaka, lijepljenje teksta | veliki umetci teksta, ravnomjeran ritam unosa, duže stanke, mnogo ispravaka, lijepljenje teksta | lijepljenje teksta           |
| `sim:diktiranje-lijepljenje` | Izmišljeni student diktira, ali je dio teksta zalijepio.                                | diktiranje                | veliki umetci teksta, lijepljenje teksta                                                        | veliki umetci teksta, lijepljenje teksta                                                        | lijepljenje teksta           |
| `sim:disleksija-umetci`      | Izmišljena studentica s disleksijom umetnula je velik dio teksta odjednom.              | disleksija                | veliki umetci teksta                                                                            | veliki umetci teksta                                                                            | veliki umetci teksta         |
| `sim:bez-prilagodbe`         | Izmišljeni student bez prilagodbe, sa stankama i ispravcima.                            | —                         | duže stanke, mnogo ispravaka                                                                    | duže stanke, mnogo ispravaka                                                                    | duže stanke, mnogo ispravaka |

## Provjere

Svaka provjera prolazi kroz sve kombinacije vrsta prilagodbe (16) i opaženih signala (32), ne samo kroz scenarije.

| Oznaka | Provjera                                       | Pravilo                                                                                                 | Slučajeva | Ishod   |
| ------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------- | ------- |
| P1     | Ništa se ne izostavlja                         | Svaki opaženi signal ostaje u prikazu, istim redom; prilagodba mijenja samo kako je signal opisan.      | 512       | prolazi |
| P2     | Lijepljenje se nikad ne objašnjava prilagodbom | Zalijepljen tekst izdvojen je za svaku vrstu prilagodbe, kao i bez nje.                                 | 512       | prolazi |
| P3     | Prilagodba nikad ne dodaje izdvajanje          | Sve što je izdvojeno uz prilagodbu izdvojeno je i bez nje: prilagodba prikaz ne može učiniti strožim.   | 512       | prolazi |
| P4     | Svaka skupina dobiva ono što joj treba         | Signali koje vrsta prilagodbe objašnjava prikazuju se kao očekivani uz prilagodbu, a ne izdvojeno.      | 512       | prolazi |
| P5     | Nema prelijevanja na druge signale             | Signal koji nijedna navedena vrsta ne objašnjava prikazuje se isto kao bez prilagodbe.                  | 512       | prolazi |
| P6     | Isti ulaz, isti prikaz                         | Redoslijed navedenih vrsta ne mijenja prikaz; isto pravilo vrijedi za svakoga, bez modela i bez učenja. | 512       | prolazi |

## Granice

- Izvještaj provjerava pravilo prikaza, ne pojedini rad. Pravilo je nepromjenjiva tablica u kodu, bez modela i bez učenja.
- Prikaz u nastavničkom sučelju (WEB) gradi se zasebnim zadatkom nakon spajanja ugovora; do tada nastavnik vidi samo oznaku prilagodbe.
- Je li sama vrsta prilagodbe podatak o zdravlju otvoreno je pitanje zaštite podataka (docs/privacy/05 t. 10 u Ductusu); sa stvarnim studentima vrijedi tek nakon odluke vlasnika i procjene učinka.
