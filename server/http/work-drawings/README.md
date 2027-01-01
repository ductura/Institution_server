# HTTP rute crteža rada

PRILOG-CRTEZ-VERZIJE-SRV, ugovor [docs/contracts/work-drawings-v1.md](../../../docs/contracts/work-drawings-v1.md):

- `POST /api/v1/student/assignments/{assignmentId}/drawings`: student bilježi novi crtež vlastitog rada s prvom verzijom (`title`, `summary`, `fileName`, `contentBase64`, `previewBase64`); vraća crtež s poviješću i `created`.
- `POST /api/v1/student/drawings/{drawingId}/versions`: sljedeća verzija (`expectedVersion`, `summary` i datoteka sa slikom).
- `GET /api/v1/student/assignments/{assignmentId}/drawings`: crteži vlastitog rada sa svim verzijama.
- `GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/drawings`: isto za čitatelja rada (nastavnik, mentor).
- `GET /api/v1/work-drawing-versions/{versionId}/preview` i `.../file`: slika za prikaz i datoteka jedne verzije, za studenta rada ili čitatelja.
- `GET /api/v1/works/{documentId}/replay-drawing-versions`: verzije crteža rada s mjestom u snimci (`afterSegmentHash`), za studenta rada ili čitatelja; čita ih izravno iz baze, bez pohrane (R-11).

`server/server.ts` montira sve preko `createWorkDrawingRoutesFor`. Servis (`service.ts`) vrstu izvodi iz nastavka i provjerava bajtove (`server/domain/work-drawings` za DWG, DXF i PDF), PNG sprema bez metapodataka (`withoutMetadata`), a SVG samo sanitiziran (`sanitizeSvg`). DWG i DXF dolaze sa zasebnom slikom (PDF, PNG ili SVG, vrsta po sadržaju); PDF, PNG i SVG su sami svoja slika. Bajtove čuva isti adapter pohrane kao privitci rada (`server/http/attachments/storage.ts`, oznaka je nasumični UUID); RPC provjerava odnos, zaključavanje predaje i granice prije pohrane i u istoj transakciji upisuje evidenciju verzije, a pogreška pohrane poništava transakciju. Pri čitanju se provjeravaju duljina i SHA-256 bajtova.

Test `work-drawings.pg.integration.test.ts` pokreće stvarne rute i servis nad migriranom bazom i privremenom pohranom.
