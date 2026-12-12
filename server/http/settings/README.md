# Čitanje postavki

`GET /api/v1/settings/catalogue` daje katalog uz živu sesiju. `GET /api/v1/settings/values` daje spremljene i naslijeđene vrijednosti u opsegu tražene razine.

Na razini `institution` administrator dobiva sve postavke svoje ustanove. Potvrđeni nastavnik i student s aktivnim upisom ili mentorstvom dobivaju samo `citation.style` i `lekta.profile` svoje ustanove, uključujući zadane vrijednosti kad nema spremljenih redaka.

## Osobne postavke

`GET /api/v1/settings/personal` daje sve osobne ključeve kataloga s vrijednošću koja za pozivatelja vrijedi i njezinim izvorom (`personal`, `institution`, `default`). `PATCH /api/v1/settings/personal` sprema više ključeva u jednoj transakciji, sve ili ništa: tijelo se najprije provjeri prema ugovoru i katalogu (422 za bilo koju pogrešnu stavku), a odbijanje baze (409, 422) vraća cijelu transakciju. Osoba je uvijek ona iz sesije; nijedna ruta ne prima ID korisnika.
