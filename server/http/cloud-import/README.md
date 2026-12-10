# cloud-import

Uvoz spremljene verzije iz OneDrivea, SharePointa (pružatelj `microsoft`, Microsoft Graph) i Google Drivea (pružatelj `google`), F4-PM2-R21-SRV (M8.11; Ductus D-198 t. 1 i t. 5). Šest ruta iz ugovora `server/contracts/routes/cloud-import.ts`:

- `GET /api/v1/cloud-imports/providers` (`cloud-imports.providers.get`): je li pružatelj uključen i ima li ova sesija token;
- `POST /api/v1/works/{documentId}/cloud-imports/{provider}/connect` (`work.cloud-imports.connect.post`): nakon vrata uvoza (`import_gate`) daje stranicu pristanka s PKCE S256;
- `GET /api/v1/cloud-imports/{provider}/callback` (`cloud-imports.callback.get`): stanje se troši jednom i mora pripadati istoj sesiji; kod se razmjenjuje na poslužitelju; uvijek 303 natrag na `returnPath` s `cloudImport=connected|failed` i `Referrer-Policy: no-referrer`;
- `GET .../versions?fileRef=` (`work.cloud-imports.versions.get`): verzije kako ih pružatelj navede, `complete` je uvijek `false`;
- `POST .../versions` (`work.cloud-imports.versions.post`): čita verziju (najviše 2 MiB, Google dokument kao DOCX izvoz), gradi manifest s `importKind` `cloud-version` i `savedAt` kroz isti čitač i RPC kao uvoz datoteke; potvrda ide postojećom `work.imports.confirm.post`;
- `POST /api/v1/cloud-imports/{provider}/disconnect` (`cloud-imports.disconnect.post`): zaboravlja token i kod Googlea ga povlači.

Token je samo u memoriji procesa (`store.ts`), vezan uz hash tokena sesije i pružatelja, najviše sat vremena; ne ide u preglednik, bazu, zapis ni grešku. Ponovno pokretanje poslužitelja briše veze. Pružatelj je uključen samo uz klijenta u okolini, `APP_ORIGIN` **i** prekidač ustanove sesije (`config/faculties/<fakultet>/import-sources.json`, zadano isključeno; PROC-DRIVE-PREKIDAC-SRV, opis u `server/external/cloud-drive/README.md`). Bez ijednog od ta tri uvjeta pružatelj je isključen: rute odgovaraju 503 `cloud_import_disabled`, a uvoz lokalne datoteke radi kao i dosad. Tko smije uvoziti odlučuje baza (`import_gate`, `prepare_import`); tuđi, nepostojeći i neispravan rad su isti 404 (C-23).
