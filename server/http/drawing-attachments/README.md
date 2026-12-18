# HTTP rute crteža rada

PRILOG-CRTEZ-VERZIJE-SRV, ugovor [docs/contracts/drawing-attachments-v1.md](../../../docs/contracts/drawing-attachments-v1.md):

- `POST /api/v1/student/assignments/{assignmentId}/drawings`: student učitava novi crtež vlastitog rada s prvom verzijom (`title`, `fileName`, `contentBase64` do 10 MiB, `displayContentBase64` do 5 MiB ili `null`, `summary`).
- `GET /api/v1/student/assignments/{assignmentId}/drawings`: crteži vlastitog rada sa svim verzijama.
- `POST /api/v1/student/drawings/{drawingId}/versions`: sljedeća verzija (`expectedVersion` i ista polja datoteke).
- `GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/drawings`: crteži rada studenta, za čitatelja rada.
- `GET /api/v1/drawings/{drawingId}/versions/{version}/file` i `.../display`: datoteka ili slika za prikaz jedne verzije, provjereni bajtovi.

`server/server.ts` montira sve preko `createDrawingAttachmentRoutesFor`. Servis (`service.ts`) vrstu datoteke izvodi iz bajtova (`server/domain/drawing-attachments`), PNG provjerava kao slike rada (`imageDetails`), a naziv mora imati nastavak te vrste. DWG se ne čita dalje, ne mijenja i ne pretvara. Bajtove čuva isti adapter pohrane kao privitci rada (`server/http/attachments/storage.ts`, oznaka je nasumični UUID); RPC provjerava odnos, zaključavanje i granice prije pohrane, a pogreška pohrane poništava transakciju. Pri čitanju se provjeravaju duljina i SHA-256 bajtova. Svaki spremljeni prijenos zapisuje `attachment.drawing_uploaded` u dnevnik, bez čekanja.
