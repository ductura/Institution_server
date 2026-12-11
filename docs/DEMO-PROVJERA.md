# Provjera demoa: dan objave i ponovni seed

Kratki popis za dan objave na stagingu i redoslijed ponovnog seeda prije demoa. Naredbe su samo u [STAGING.md](STAGING.md); ovdje je redoslijed i što se očekuje.

`<APP_ORIGIN>` je adresa fronta, `<adresa usluge>` adresa usluge poslužitelja ([STAGING.md](STAGING.md), koraci 1 i 2). Računi su izmišljeni računi `demo-*` lažnog pružatelja prijave iz seeda (korak 6).

## A. Popis provjera za dan objave (oko 10 minuta)

Redom. Ako korak padne, stani i javi orkestratoru; ne nastavljaj demo na tom dijelu.

### 1. Zdravlje

- [ ] `GET <adresa usluge>/api/v1/health` vraća 200, `status: ok`, a `apiVersion` je verzija koju si objavio.
- [ ] `GET <APP_ORIGIN>/api/v1/health` vraća 200 (front prosljeđuje poslužitelju).
- [ ] `GET <APP_ORIGIN>/api/v1/ready` vraća 200 i `database`, `storage`, `signing` su `ok`. Ako `storage` ili `signing` nije `ok`, predaja neće proći (potvrda se ne može potpisati ni pohraniti).
- [ ] `<APP_ORIGIN>/` (Preloader) i `<APP_ORIGIN>/ulaz` vraćaju 200.

### 2. Prijava (svaka uloga u zasebnom privatnom prozoru)

- [ ] `<APP_ORIGIN>/aplikacija/prijava` nudi poveznicu „Prijava sustavom AAI@EduHr”.
- [ ] `demo-student` završava na „Vaš studentski prostor” (`/aplikacija/fakultet/demo-fakultet/zadaci`).
- [ ] `demo-teacher` završava na „Moji kolegiji” (`/aplikacija/fakultet/demo-fakultet/nastavnik`).
- [ ] `demo-operater` (administrator ustanove) završava na „Pregled ustanove” (`/aplikacija/ustanova`).
- [ ] Student koji otvori `/aplikacija/nastavnik` ili `/aplikacija/ustanova` vraća se na svoj prostor, a `/aplikacija/operater/stanje-sustava` mu pokazuje „Nemate ovlasti za ovaj prikaz”.

### 3. Rad i predaja

- [ ] Student otvara zadatak, piše rečenicu i u traci stanja vidi „Spremljeno na poslužitelju”.
- [ ] Predaja: „Predaja rada” → „Prije predaje” („Ništa ne blokira predaju.”) → „Izjava” („Spremi izjavu”, zatim „Potvrđujem izjavu”) → „Predaj rad” → dijalog „Predati rad?” → potvrda „Predano …” s otiskom.
- [ ] Nakon predaje rad pokazuje „Rad je predan, tekst je zaključan”.
- [ ] Nastavnik u kolegiju uz studenta vidi „Predano” i otvara točno taj rad.

**Predaja je nepovratna.** Seed rad „Seminarski rad: kućno kompostiranje” ostavi otvoren za pokazivanje pisanja; probnu predaju napravi na zasebnom zadatku (nastavnik izradi kolegij i kod za upis, student se upiše). Ponovni seed predani rad ne vraća u otvoreno stanje (vidi B).

### 4. Odjava

- [ ] „Odjava” → „Odjavi se” vodi na početnu stranicu.
- [ ] Nakon odjave zaštićena stranica (`<APP_ORIGIN>/aplikacija/profil`) ponovno traži prijavu.

### 5. Prikazi po ulogama (svaki se otvara i ima naslov)

- [ ] Student: `/rad`, `/profil`, `/moja-prava`, `/upis`, `/pomoc`, `/stanje`.
- [ ] Nastavnik: `/nastavnik`, `/nastavnik/kolegiji`, `/nastavnik/kalendar`, `/nastavnik/mentorstva`, `/nastavnik/banka-komentara`, `/nastavnik/zbirni`.
- [ ] Administrator ustanove: `/ustanova`, `/ustanova/korisnici`, `/ustanova/kolegiji`, `/ustanova/postavke`, `/ustanova/pravila`, `/ustanova/etape`, `/ustanova/dnevnik-radnji`, `/ustanova/cuvanje`, `/ustanova/isvu`, `/ustanova/pragovi`, `/ustanova/otvaranja-kolegija`, `/ustanova/izvoz-podataka`, `/ustanova/predlozak-rada`.
- [ ] Operaterski prikazi (`/operater/...`): vidi „Ograničenja” prije nego što ih pokažeš.

## B. Ponovni seed prije FPZ demoa 14. 12. (radi Daniel)

Izvor istine je [STAGING.md](STAGING.md), koraci 6, 6b i 6c. Ovo je samo redoslijed; naredbe se uzimaju iz tog dokumenta, iz korijena SRV repoa na commitu koji je objavljen na stagingu.

1. Provjeri da je staging na commitu koji želiš pokazati i da je popis A.1 zelen.
2. **Korak 6 (seed), cijeli postupak iz [STAGING.md](STAGING.md).** Prvo provjeri `rolbypassrls` vlasnika (korak 3):
   - `t`: `bash scripts/staging/baze.sh 6` pušta cijeli seed. Skripta skriveno traži adresu baze i issuer lažnog pružatelja prijave i ništa ne zapisuje na disk.
   - `f` (vjerojatno na Renderu): `baze.sh 6` pušta samo prvi dio (ustanove i issuer). Demo blok (administrator `demo-operater`, nastavnici, kolegiji, zadaci) ide zatim posebnom transakcijom s privremenim pravilom iz koraka 6, s provjerom pravila na tablici poslije. Bez tog bloka korak 6c ne prolazi.
   - Drugo pokretanje ne dodaje ništa.
3. **Korak 6c (bogati demo):** naredbe iz odlomka 6c (`db/main/local/demo-bogato.sql`). Skripta `baze.sh` ovaj korak nema. Ako naredba padne, ne upisuje se ništa. Drugo pokretanje dodaje samo 92 zatvorene sesije.
4. **Provjera brojki, prije `REVOKE`:** upit iz 6c mora vratiti `16|80|4|13|4` (kolegiji, popis, grupe, mentorstva, rokovi).
5. **`REVOKE`** iz 6c pokreni uvijek, i kad korak ili provjera padne.
6. Ponovi popis A.2 do A.4 s `demo-student`, `demo-teacher` i `demo-operater`.

Što ponovni seed **ne** radi: ništa ne briše i ništa ne vraća na početno stanje. Predani radovi ostaju predani, a kolegiji i upisi nastali probama ostaju. Ako prije demoa treba čisto stanje, to je nova baza po koracima 3, 4, 6, 6b i 6c, i to je Danielova odluka. Korak 6b (ključ potpisa u registru) nova baza ne nasljeđuje: bez njega predaja vraća 503 `signing` iako `/ready` javlja `signing: ok`. Naredbe za 6b nisu u `STAGING.md` na `main` (vidi odlomak 6b), pa ih prije nove baze treba prenijeti.

## Ograničenja

- **Operaterski prikazi.** `/operater/*` se otvara administratoru ustanove i mrežnom inženjeru, ali „Infrastruktura”, „Događaji sustava” i „Mjerila pilota” traže račun operatera platforme ili dopuštenje „infrastruktura”. Seed i korak 6c takav račun ne stvaraju, pa ti prikazi s demo računima vraćaju 403. Dok se to ne riješi, na demou pokaži samo „Stanje sustava” (stara adresa `/operater/topologija` vodi na nj), „Aktivne sesije”, „Postavke”, „Alati”, „Upute” i „Sigurnosni ključ”.
- Administrator ustanove provjeren je računom `demo-operater`; `demo-admin` nije prošao ovaj popis.

## Lokalni prolaz 11. 12. 2026.

Lokalni stog (svježi `main` WEB-a i SRV-a, lažni pružatelj prijave, seed iz koraka 6 bez 6c): popis A.1, A.2, A.4 i A.5 prošao je za studenta, nastavnika i administratora ustanove. Predaja i pregled nastavnika (sistemski testovi INT-03, INT-04 i INT-15 u WEB repou) prošli su 3 od 3 u drugom pokretanju; u prvom je editor ostao na „Sinkroniziram” i predaja nije završila. Staging tim prolazom nije diran.
