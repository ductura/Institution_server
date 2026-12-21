# Ograničenje broja zahtjeva

Server ograničava broj zahtjeva po IP adresi prije usmjeravanja. Za rute koje traže prijavu provjerava račun kroz postojeći čitač sesije i primjenjuje zasebnu kvotu po operaciji API-ja. Sesije istog računa u istoj ustanovi dijele kvotu. Promjena parametra putanje ili upita ne stvara novu kvotu. Upis kodom (`POST /api/v1/institution/enrollments` i `POST /api/v1/student/enrollments`) je klasa `ENROLL`: IP kvota je široka da cijela učionica iza istog NAT-a može upisati kod u istoj minuti, a pogađanje koda zaustavlja kvota po korisniku (10 u minuti) i ograničenje po korisniku i kodu u bazi. Javne rute, prijava i odjava podliježu IP ograničenju. Odgovor 429 šalje `Retry-After` u cijelim sekundama.

Postavi varijable okruženja `DUCTURA_RATE_LIMIT_<KLASA>_PER_IP` i `DUCTURA_RATE_LIMIT_<KLASA>_PER_ACCOUNT`. Vrijednosti su cijeli brojevi od 1 do 100000. Server odbija pokretanje ako je zadana nevaljana vrijednost.

## Granice iz postavki (ARH-S5g)

Administrator aplikacije sprema granice na razini „Mreža i sigurnost” (`network_security`), ključevima `network.rate_limit_<klasa>_per_ip` i `network.rate_limit_<klasa>_per_account`. `createLiveRateLimits` (`live-limits.ts`) za svaku granicu bira:

1. kad je varijabla okruženja postavljena, manju od varijable i postavke: varijabla je gornja granica koju konzola može suziti, ali ne i proširiti;
2. bez varijable postavku;
3. bez postavke varijablu, a bez nje zadanu vrijednost iz tablice niže.

- Limiter čita granice iz memorije, nikad iz baze. Postavke se čitaju pri pokretanju i zatim svakih 30 s (`RATE_LIMIT_REFRESH_MS`), pa promjena vrijedi najkasnije nakon tog razmaka i trajanja jednog čitanja. Do prvog uspješnog čitanja vrijede varijabla i zadana vrijednost.
- Kad čitanje ne uspije, ostaju zadnje poznate granice. Drugi neuspjeh zaredom piše `rate_limit.settings_unavailable`, a prvo uspješno čitanje nakon njega `rate_limit.settings_restored`. Razlog se ne zapisuje.
- Najniža vrijednost iz postavke je četvrtina zadane granice tog ključa, a najmanje 10 (`minSettingOf` u `server/traffic`; isti je `min` u katalogu postavki): prijava 10, upis 75 i 10, spremanje 300 i 30, ostalo 750 i 75. Varijabla okruženja smije biti od 1.
- Vrijednost ispod te granice, iznad 100000 ili koja nije cijeli broj zanemaruje se kao da postavke nema; `rate_limit.setting_ignored` nosi samo ime ključa.
- `DUCTURA_RATE_LIMIT_SETTINGS=off` isključuje čitanje postavki: vrijede samo varijable i zadane vrijednosti (postupak: [docs/OPERATIONS.md](../../../docs/OPERATIONS.md) §2). Druga postavljena vrijednost zaustavlja pokretanje.
- `GET /api/v1/health` broji se zasebno i samo granicom `DEFAULT` iz okoline, pa provjera zdravlja ne ovisi o postavkama.
- Svaki proces ima svoje čitanje i svoje kvote. Kod više instanci promjena stiže do svake u njezinu razmaku, a ukupna je granica zbroj granica po instanci.
- Politika izlaza ustanove (niže) ne ovisi o ovim postavkama; mijenja se samo bazni prag koji vrijedi izvan njezinih raspona i ondje gdje politika sama upućuje na bazni prag.

## Zadane granice

| Klasa     | Zadano po IP-u | Zadano po računu i operaciji |
| --------- | -------------: | ---------------------------: |
| `LOGIN`   |             30 |                            — |
| `ENROLL`  |            300 |                           10 |
| `SAVE`    |           1200 |                          120 |
| `DEFAULT` |           3000 |                          300 |

IP kvote nadopunjuju se kroz minutu. Minuta za račun počinje prvim zahtjevom u toj kvoti. Svaki proces vodi vlastite kvote u memoriji. Pri 50 000 aktivnih parova račun–operacija nove kvote čekaju najbliži istek.

## Politika izlaza ustanove (SRV-NAT-POLITIKA)

`DUCTURA_RATE_LIMIT_EGRESS_POLICY` je popis unosa `<adresa ili CIDR>=<profil>` odvojenih zarezom, profil `300`, `1000` ili `2000` (npr. `198.51.100.0/24=1000`). Rasponi slijede pravila `TRUSTED_PROXIES` (bez bitova domaćina, ne šire od /8 ili /16), ne smiju se preklapati, najviše 16 unosa. Prazna ili nepostavljena vrijednost isključuje politiku. Nevaljana vrijednost isključuje politiku i server odbija pokretanje s porukom koja navodi varijablu, nikad vrijednost. Vrijednost se ne postavlja ni u jedno okruženje iz repoa; postavlja je vlasnik.

Adresa je klijentska adresa koju je utvrdio sloj `clientIp` (`server/traffic/client-ip.ts`). Adresa izvan svih raspona ostaje na baznim pragovima iz tablice gore. Za adresu u rasponu vrijede zasebni spremnici (stopa u minuti · početni kapacitet) po unosu:

| Spremnik                                                                  | 300          | 1000          | 2000          |
| ------------------------------------------------------------------------- | ------------ | ------------- | ------------- |
| Početak AAI prijave                                                       | 360 · 60     | 1200 · 200    | 2400 · 400    |
| Povratak AAI s valjanom oznakom                                           | 450 · 90     | 1500 · 300    | 3000 · 600    |
| Spremanje (potvrđena sesija)                                              | 2400 · 600   | 6000 · 2000   | 12000 · 4000  |
| Ostalo (potvrđena sesija)                                                 | 12000 · 3000 | 30000 · 10000 | 60000 · 20000 |
| Predaja (`submission`, `submission/v2`, `submission/v3`, `submission/v4`) | 450 · 300    | 1500 · 1000   | 3000 · 2000   |
| Čitanje vlastitog stanja predaje                                          | 900 · 300    | 3000 · 1000   | 6000 · 2000   |

Ukupne granice po profilu, preko svih njegovih raspona: AAI razmjena (povratak s oznakom) kao spremnik povratka, a ulaz u bazu (povratak s oznakom i svaki zahtjev s kolačićem sesije, prije provjere sesije) kao spremnik „Ostalo”.

- Širu kvotu povratka dobiva samo zahtjev čiji `state` i kolačić pokušaja odgovaraju jednokratnoj oznaci koju je server izdao pri dopuštenom početku prijave iz istog raspona; oznaka traje koliko i pokušaj (300 s). Krivotvorena, istekla, iskorištena ili tuđa oznaka ostaje na baznom pragu prijave.
- Kolačić sam nije dokaz: profil potvrđene sesije vrijedi tek nakon provjere sesije. Zahtjev bez sesije, i javna ruta, troše bazni prag adrese.
- Po računu iz raspona: najviše 6 pokušaja predaje i 12 čitanja vlastitog stanja predaje u minuti, uz postojeće kvote po računu.
- Upis (`ENROLL`) ostaje na baznom pragu. Svaki odgovor 429 nosi `Retry-After`. Spremnici i oznake žive u memoriji procesa.
