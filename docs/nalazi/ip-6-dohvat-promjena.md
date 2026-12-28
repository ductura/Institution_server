# IP-6: dohvat promjena zajedničkog rada

Mjerenje na lokalnom Postgresu 17, 25. 12. 2026. Plan: [ISTODOBNO-PISANJE.md](https://github.com/ductura/.github/blob/main/docs/plan/reprodukcija-i-editor/ISTODOBNO-PISANJE.md), zadatak IP-6. Prethodno mjerenje: [ip-1-istodobno-pisanje.md](ip-1-istodobno-pisanje.md). Osobe i tekst su izmišljeni.

## Zaključak

**Dohvat novih promjena ne usporava s duljinom rada, a red pred bazom sprječava da navala dohvata ostavi druge rute bez veze.**

| Pitanje                                         | Izmjereno                                                                               |
| ----------------------------------------------- | --------------------------------------------------------------------------------------- |
| Zadnje tri promjene, rad od 1.000 do 20.001     | p50 10–11 ms, p95 oko 12 ms, neovisno o duljini                                         |
| Cijeli rad od početka, 20.001 odsječak          | 79 stranica, 7,0 s; lanac, sažetci i glava se slažu                                     |
| Rez na predanoj reviziji                        | 67 → 17 ms sa statistikom tablica, 499 → 33 ms bez nje (p50)                            |
| 3.000 dohvata u sekundi, drugi zahtjevi na bazu | bez reda 5 od 48 pada i p50 je 4 s; s redom nijedan ne pada i p95 je 14 ms              |
| Koliko dohvata podnosi jedan proces             | oko 200 u sekundi bez odbijanja; iznad oko 290 višak dobiva 503                         |
| Spremanje uz dohvate                            | nijedno nije odbijeno, ali je sporije: baza i svi klijenti dijele ista četiri procesora |

## Kako je mjereno

Računalo ima 4 jezgre (Xeon 2,10 GHz) i 15 GB memorije, Node v24.24.0; baza radi na istom računalu. Bazen aplikacije ima 10 veza, a čekanje na vezu istječe nakon 5 s. Čitač se poziva izravno, bez HTTP-a, a pohrana je u memoriji. Gdje piše „pohrana 20 ms”, svako čitanje odsječka umjetno traje toliko. Brojevi zato vrijede za omjere i oblik, a ne kao obećanje za produkciju.

## Duljina rada

| Odsječaka | Zadnje tri promjene, p50 / p95 | Cijeli rad         | Jedna puna stranica, p50 / p95 |
| --------- | ------------------------------ | ------------------ | ------------------------------ |
| 1.000     | 10,4 / 11,8 ms                 | 4 stranice, 0,3 s  | nije izdvojeno                 |
| 15.000    | 10,3 / 11,5 ms                 | 59 stranica, 5,3 s | 85,4 / 107 ms                  |
| 20.001    | 10,7 / 12,3 ms                 | 79 stranica, 7,0 s | 85,1 / 105,7 ms                |

Odsječak je u prosjeku imao oko 1.512 bajtova.

## Rez na predanoj reviziji

Dok predaja stoji, popis se reže na predanoj reviziji. Prvi oblik upita tražio je tu reviziju kroz sve potvrde rada i za svaku otvarao zapis potvrde. Novi najprije nađe odsječak, a zatim samo njegovu potvrdu. Ako odsječka nema, vrijedi stari put, pa je ishod isti.

Rad ima 15.000 odsječaka, a predaja stoji na reviziji 14.990. U zagradi je broj ponavljanja. Oba su oblika mjerena s indeksom potvrda po odsječku (`20261227880000`, IP-17).

| Stanje                     | Prije, p50 / p95 / najviše   | Poslije, p50 / p95 / najviše |
| -------------------------- | ---------------------------- | ---------------------------- |
| bez statistike tablica     | 420,6 / 469,5 / 469,5 ms (3) | 33,0 / 45,4 / 48,8 ms (200)  |
| sa statistikom (`ANALYZE`) | 44,0 / 56,1 / 72,6 ms (30)   | 8,2 / 10,1 / 10,7 ms (200)   |

U sva četiri slučaja vraćene su iste promjene i ista glava. Na ranijem, većem skupu s više timova prvi je oblik bez statistike trajao 8,9–11,9 s; taj skup s novim oblikom nije ponovljen. Potvrda odsječka traži se kroz indeks `evidence_receipt_segment_idx`, koji je dodan uz IP-17. Prije njega je novi oblik sa statistikom trajao 16,9 ms (p50), a sada 8,2 ms; bez statistike razlike nema. Ovaj rad ne dodaje svoj indeks.

## Red pred bazom

Bez reda svaki dohvat odmah traži vezu iz bazena, pa navala dohvata drži sve veze i drugi zahtjevi čekaju do isteka. S redom dohvati istodobno drže najviše dvije petine bazena (4 od 10), čekaju najviše dvije petine isteka veze (2 s), a čeka ih najviše 512. Višak dobiva 503. Broj mjesta i čekanje računaju se iz veličine bazena i isteka veze.

Svaki dohvat traži tri promjene, pohrana 20 ms. „Drugi zahtjev” je kratak upit na istom bazenu svakih 50 ms.

| Opterećenje            | Red | Obavljeno u sekundi | Dohvat, p50 / p95 / p99 | Drugi zahtjev, p50 / p95 / p99 | Drugih palo | Dohvata bez odgovora          |
| ---------------------- | --- | ------------------- | ----------------------- | ------------------------------ | ----------- | ----------------------------- |
| 200/s, 20 s            | ne  | 200                 | 32 / 131 / 171 ms       | 4,4 / 63,6 / 95,4 ms           | 0           | 0                             |
| 200/s, 20 s            | da  | 200                 | 32 / 36 / 52 ms         | 4,1 / 6,6 / 11,1 ms            | 0           | 0                             |
| 400/s, 20 s            | ne  | 319                 | 2892 / 4826 / 5047 ms   | 3075 / 4809 / 4993 ms          | 1           | 18 isteklo                    |
| 400/s, 20 s            | da  | 287                 | 1798 / 1833 / 1839 ms   | 7,3 / 11,9 / 14 ms             | 0           | 1.749 od 8.000 odbijeno (503) |
| 3.000 u jednoj sekundi | ne  | 305                 | 2890 / 5066 / 5080 ms   | 4046 / 5001 / 5012 ms          | 5 od 48     | 1.149 isteklo                 |
| 3.000 u jednoj sekundi | da  | 273                 | 1349 / 1848 / 1859 ms   | 6,9 / 14,2 / 38,4 ms           | 0           | 2.235 odbijeno (503)          |

Red ne ubrzava dohvat pod prevelikim opterećenjem, nego višak odbija ranije i čuva ostale rute. Neki dohvat smije biti odbijen, spremanje ne smije.

## Spremanje uz dohvate

Mjereno prije uvođenja reda: 10 timova po 4 pisca, 30 s. Pisci imaju vlastiti bazen, ali istu bazu i računalo.

| Dohvata u sekundi | Potvrda spremanja, p50 / p95 | Odsječaka po timu na sat | Odbijenih spremanja |
| ----------------- | ---------------------------- | ------------------------ | ------------------- |
| 0                 | 149 / 270 ms                 | 9.965                    | 0                   |
| 40                | 213 / 407 ms                 | 7.913                    | 0                   |
| 100               | 349 / 475 ms                 | 6.339                    | 0                   |
| 200               | 554 / 909 ms                 | 3.891                    | 0                   |

Usporava zajednički procesor, a ne zaključavanje: dohvat ne uzima bravu tima. Spremanje s uključenim redom nije zasebno izmjereno.

## Granice mjerenja

- Mrežna i stvarna S3 pohrana nisu mjerene, ni HTTP sloj.
- Jedan proces poslužitelja. Više procesa ima svaki svoj red i svoj bazen, pa se mjesta zbrajaju.
- Granice po mreži za najveće profile dopuštaju više dohvata nego što ih jedan ovakav proces može obaviti. Isto već vrijedi za ostale rute s bazom; višak ovdje dobiva 503.
- Web zato pita rjeđe od jednom u sekundi dok IP-10 ne uvede dojavu.
