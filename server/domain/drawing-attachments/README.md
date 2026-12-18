# server/domain/drawing-attachments

Crteži uz rad (PRILOG-CRTEZ-VERZIJE-SRV): verzionirani prilozi u formatu DWG, DXF, SVG, PDF ili PNG. Samo čiste funkcije bez I/O-a.

- **Format** (`file-format.ts`): format se nikad ne uzima od klijenta, ni iz vrste medija ni iz nastavka imena. `drawingFormatOf` čita bajtove (DWG po oznaci verzije `AC1001` do `AC1032`, DXF binarni ili tekstni s parovima kod/vrijednost od `0 SECTION` do `0 EOF`, PDF po `%PDF-`, PNG po potpisu i IHDR-u, SVG kao UTF-8 s korijenom `<svg>`), a ime datoteke mora završavati nastavkom tog formata. DWG se sprema točno kako je poslan i nikad se ne mijenja ni pretvara.
- **SVG** (`svgIsInert`): odbija se svaki SVG koji može izvršiti kod ili dohvatiti nešto izvan sebe: DOCTYPE i entiteti, instrukcije obrade osim XML deklaracije, `script`, `foreignObject`, ugrađeni dokumenti, animacije, atributi `on…`, `javascript:` i `vbscript:`, CSS `@import`, te svaka poveznica (href, CSS `url()`) koja nije fragment istog dokumenta ili ugrađena PNG, JPEG ili GIF slika.
- **Prikaz**: verzija smije imati i izvezenu sliku za prikaz u pregledniku, samo SVG, PDF ili PNG.
- **Granice** (iste drži baza): 10 MiB po crtežu, 5 MiB po slici za prikaz, 50 crteža i 500 MiB po radu, 100 verzija po crtežu; naslov do 200 i sažetak promjene do 500 znakova (`version-input.ts`).

Ništa ovdje ne ocjenjuje, ne rangira i ne sankcionira. Uvozi samo [`../research-attachments`](../research-attachments/README.md) (ime datoteke, UTF-8, prefiks).
