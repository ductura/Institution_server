# HTTP rute priloga istraživanja

SRV-PRILOZI-ISTR, ugovor [docs/contracts/research-attachments-v1.md](../../../docs/contracts/research-attachments-v1.md):

- `POST /api/v1/student/assignments/{assignmentId}/research-attachments`: student učitava prilog vlastitog rada (`kind`, `fileName`, `contentBase64` do 10 MiB i polja opisa); vraća prilog s citatom i `created`.
- `GET /api/v1/student/assignments/{assignmentId}/research-attachments`: prilozi vlastitog rada i paket predaje.
- `PUT /api/v1/student/research-attachments/{attachmentId}`: sljedeća verzija opisa (`expectedVersion` i polja opisa).
- `GET /api/v1/research-attachments/{attachmentId}`: prilog i njegovi provjereni bajtovi, za studenta rada ili čitatelja.
- `GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/research-attachments`: prilozi rada studenta i paket predaje, za čitatelja rada (nastavnik, mentor).

`server/server.ts` montira sve preko `createResearchAttachmentRoutesFor`. Servis (`service.ts`) vrstu datoteke izvodi iz nastavka i provjerava bajtove (`server/domain/research-attachments`; `.json` mora biti i jedan JSON tekst, preko `parseJson`), opis obrezuje i provjerava, a citat i SHA-256 manifesta paketa računa iz zapisa baze. Bajtove čuva isti adapter pohrane kao privitci rada (`server/http/attachments/storage.ts`, oznaka je nasumični UUID); RPC provjerava odnos, zaključavanje i granice prije pohrane, a pogreška pohrane poništava transakciju. Pri čitanju se provjeravaju duljina i SHA-256 bajtova.

Test `research-attachments.pg.integration.test.ts` pokreće stvarne rute i servis nad migriranom bazom i privremenom pohranom.
