# server/domain/work-drawings

Crteži kao verzirani prilozi rada (PRILOG-CRTEZ-VERZIJE-SRV; ugovor [docs/contracts/work-drawings-v1.md](../../../docs/contracts/work-drawings-v1.md)). Samo čiste funkcije bez I/O-a.

- **Vrsta datoteke** (`file-type.ts`): vrsta se nikad ne uzima od klijenta. `drawingMediaTypeOfFileName` je izvodi iz nastavka imena (zatvoren popis: DWG, DXF, SVG, PDF, PNG), a `isDwg`, `isDxf` i `isPdf` provjeravaju da bajtovi jesu ta vrsta: DWG počinje oznakom verzije `AC1012` do `AC1039`; DXF je binarni (22 bajta oznake na početku) ili tekstni, kojem je prva skupina (nakon komentara 999) `0/SECTION`, a zadnja `0/EOF`; PDF počinje s `%PDF-`. PNG i SVG provjerava servis rute, jer ih i prepisuje (PNG bez metapodataka, SVG sanitiziran).
- **Granice** (iste drži baza): datoteka do 16 MiB, zasebna slika za prikaz do 8 MiB, SVG do 512 KiB; po radu 50 crteža i 512 MiB pohrane; po crtežu 100 verzija; naslov 1 do 200 znakova, sažetak verzije do 500 (obavezan od druge verzije).

Ništa ovdje ne ocjenjuje, ne rangira i ne sankcionira. Ne uvozi ništa.
