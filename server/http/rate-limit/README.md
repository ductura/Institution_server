# Ograničenje broja zahtjeva

Server ograničava broj zahtjeva po IP adresi prije usmjeravanja. Za rute koje traže prijavu provjerava račun kroz postojeći čitač sesije i primjenjuje zasebnu kvotu po operaciji API-ja. Sesije istog računa u istoj ustanovi dijele kvotu. Promjena parametra putanje ili upita ne stvara novu kvotu. Upis kodom (`POST /api/v1/institution/enrollments` i `POST /api/v1/student/enrollments`) je klasa `ENROLL`: IP kvota je široka da cijela učionica iza istog NAT-a može upisati kod u istoj minuti, a pogađanje koda zaustavlja kvota po korisniku (10 u minuti) i ograničenje po korisniku i kodu u bazi. Javne rute, prijava i odjava podliježu IP ograničenju. Odgovor 429 šalje `Retry-After` u cijelim sekundama.

Postavi varijable okruženja `DUCTURA_RATE_LIMIT_<KLASA>_PER_IP` i `DUCTURA_RATE_LIMIT_<KLASA>_PER_ACCOUNT`. Vrijednosti su cijeli brojevi od 1 do 100000. Server odbija pokretanje ako je zadana nevaljana vrijednost.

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
