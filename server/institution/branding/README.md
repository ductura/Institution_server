# server/institution/branding

Čista provjera prikaznog znaka ustanove (SRV-USTANOVA-ZNAK): `readLogo` čita Base64 logotipa samo kao jedan pravopis bajtova, najviše 256 KiB, i samo kao cijeli PNG (potpis, IHDR, podaci, IEND) ili WebP (RIFF s točnom duljinom, `VP8 `, `VP8L` ili `VP8X`) s dimenzijama od 1 do 4096 piksela; SVG i drugi tipovi nikad. `parseBrandingBody` daje zapis za port baze ili `undefined` (422). Tablica iste granice provjerava ponovno.
