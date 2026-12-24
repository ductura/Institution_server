# gdocs

Uvoz iz Google Docsa i izvoz u Google Docs, SRV-GDOCS (Graditelj, Ductus#2071 c.7627669847). Tri rute iz ugovora `server/contracts/routes/gdocs.ts`:

- `GET /api/v1/gdocs` (`gdocs.status.get`): `enabled` i `connected`; web prema `enabled` prikazuje ili skriva gumbe „Uvezi iz Google Docsa” i „Izvezi u Google Docs”.
- `POST /api/v1/gdocs/connect` (`gdocs.connect.post`): stranica Googleova pristanka (PKCE S256, opseg `drive.file`, bez offline pristupa) koja nije vezana uz vrata uvoza jednog rada. Google vraća preglednik na postojeći `cloud-imports.callback.get`, koji token sprema u istu memorijsku pohranu.
- `POST /api/v1/works/{documentId}/gdocs-export` (`work.gdocs-export.post`): isti DOCX kao `work.export.get` (isti čitač, ista pravila fakulteta i stil navoda, ista prava: vlasnik i nastavnik zadatka; čitanje nastavnika upisuje dnevnik pristupa), poslan Driveu jednim multipart zahtjevom s pretvorbom u Google dokument.

Uključeno je samo uz prekidač `GDOCS_ENABLED` (`server/domain/gdocs`, zadano isključeno), Googleov OAuth klijent u okolini, `APP_ORIGIN` i Google izvor uključen za ustanovu sesije (`config/faculties/<fakultet>/import-sources.json`). Inače 503 `gdocs_disabled`.

Token je samo u memoriji procesa, u pohrani uvoza iz oblaka (`server/http/cloud-import/store.ts`), vezan uz hash tokena sesije; `server.ts` stvara jednu pohranu za obje skupine ruta, pa se student spaja jednom, a `cloud-imports.disconnect.post` prekida i izvoz. Token ne ide u preglednik, bazu, zapis ni grešku. Redoslijed provjera izvoza: kolačić (401), ID rada (404), tijelo (415, 400, 422), živa sesija (401), prekidač (503), veza s Googleom (409, prije čitanja rada, pa nastavnik ne dobiva redak dnevnika za izvoz koji ne može uspjeti), rad (404), DOCX (503, 413), Drive (409 kad odbije token i token se zaboravlja, inače 503).

Uvoz iz Google Docsa koristi postojeće rute uvoza iz oblaka s pružateljem `google` (`server/http/cloud-import/README.md`).
