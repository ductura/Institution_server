# server/institution/branding

Čista provjera prikaznog znaka ustanove (SRV-USTANOVA-ZNAK): `readLogo` čita Base64 logotipa samo kao jedan pravopis bajtova, najviše 256 KiB, i samo kao cijeli PNG (potpis, IHDR, podaci, IEND) ili mirni WebP (RIFF s točnom duljinom i chunkovima koji ga popunjavaju; jedan `VP8 ` ili `VP8L` bitstream s podacima, sam ili iza `VP8X` iste veličine platna; bez animacije) s dimenzijama od 1 do 4096 piksela; SVG i drugi tipovi nikad. `parseBrandingBody` daje zapis za port baze ili `undefined` (422). Tablica iste granice provjerava ponovno.
