# server/domain/work-drawings

Crteži kao verzirani prilozi rada (PRILOG-CRTEZ-VERZIJE-SRV; ugovor [docs/contracts/work-drawings-v1.md](../../../docs/contracts/work-drawings-v1.md)). Samo čiste funkcije bez I/O-a.

- **Vrsta datoteke** (`file-type.ts`): vrsta se nikad ne uzima od klijenta. `drawingMediaTypeOfFileName` je izvodi iz nastavka imena (zatvoren popis: DWG, DXF, SVG, PDF, PNG), a `isDwg`, `isDxf` i `isPdf` provjeravaju da bajtovi jesu ta vrsta: DWG počinje oznakom verzije `AC1012` do `AC1039`; DXF je binarni (22 bajta oznake na početku) ili tekstni, kojem je prva skupina (nakon komentara 999) `0/SECTION`, a zadnja `0/EOF`; PDF počinje s `%PDF-`. PNG i SVG provjerava servis rute, jer ih i prepisuje (PNG bez metapodataka, SVG sanitiziran).
- **Granice** (iste drži baza): datoteka do 16 MiB, zasebna slika za prikaz do 8 MiB, SVG do 512 KiB; po radu 50 crteža i 512 MiB pohrane; po crtežu 100 verzija; naslov 1 do 200 znakova, sažetak verzije do 500 (obavezan od druge verzije).

Ništa ovdje ne ocjenjuje, ne rangira i ne sankcionira. Ne uvozi ništa.

## Zabilježeni koraci konstrukcije (R-108, R-109 i TEH-35)

[Odvojeni model](construction.ts) obrađuje primjere s izričitim identitetima crteža, verzija i elemenata. Nije povezan s datotekama ni javnim sučeljem. Trenutačni prilozi nemaju takav protokol. Iz dviju slika nije moguće utvrditi da prikazuju pomak iste točke.

- Koraci se čitaju od prve verzije bez preskakanja. Nedostaje li verzija ili veza, model ne vraća djelomičnu putanju.
- Slobodna točka ima koordinate. Polovište ovisi o dvije različite postojeće točke. Ovisnosti mogu ići samo prema ranijim definicijama. Oznaka namjene dolazi iz koraka. Ne izvodi se iz položaja ili sličnosti.
- Potiskivanje zadržava definiciju, ali skriva položaj i blokira ovisne elemente. Obnova računa položaje prema trenutačnim ulazima. Uvoz bez postupka ima zasebnu oznaku i nema položaj iz kojega bi drugi koraci mogli računati.
- Probni pomak prihvaća samo slobodnu, nepotisnutu točku na zadnjem stanju. Svaka proba počinje iz istog zabilježenog stanja. Ne nastaje nova verzija ni zaključak o autoru.

Model očekuje interne podatke i primjenjuje postojeću granicu broja verzija crteža. Prije povezivanja s vanjskim ulazom treba odrediti opseg i izvor koraka, provjeriti ovlasti i format te ograničiti ukupan broj operacija ili uvesti djelomičan ponovni izračun. Trenutačno se nakon svake operacije obilaze svi definirani elementi.

## Zasebna lokalna provjera postupka

`construction.ts` računa slobodne točke i polovišta samo iz zadanih koraka. `construction-review.ts` provjerava zatvoreni ogledni ulaz u kanonskom JSON-u. Pozivatelj unaprijed daje oznaku crteža, točan broj koraka svake verzije, najveći broj koraka u cijelom nizu i najveću veličinu u bajtovima. Granice moraju dolaziti izvan samog ulaza. Trošak jednog prolaza u najgorem slučaju kvadratno raste s brojem koraka. Nakon provjere svih verzija pokusni pomak računa se samo nad koracima zaključno s odabranim. Ne mijenja zapis. Točke se povezuju isključivo po oznaci. Uvezeni oblik bez postupka ostaje označen kao takav.

Ovaj pokus nema rutu ni upis. Broj koraka ne potvrđuje izvor ni vjerodostojnost sadržaja. Ugovor za crteže v1 veže verziju uz otiske datoteke i slike. Ne donosi korake konstrukcije, njihove oznake ni popis ovisnosti. Prije povezivanja potrebno je zasebno ugovoriti izvor i provjeru tog postupka uz točnu verziju i njezine otiske, obuhvat predaje i pravo čitanja. Iz datoteke ili sličnosti slika ne izvodimo te podatke.
