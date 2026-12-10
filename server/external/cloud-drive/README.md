# server/external/cloud-drive

Područje iz [karte servera](../../../docs/server-map.md).

## Što radi

Port spremljenih verzija jedne datoteke koju student izričito odabere u OneDriveu, SharePointu (oboje Microsoft Graph, pružatelj `microsoft`) i Google Driveu (pružatelj `google`), F4-PM2-R21-SRV (M8.11; Ductus D-198 t. 1 i t. 5). Pristup je delegiran na datoteku, nikad prijava (D-09): autorizacijski kod s PKCE S256, najuži opseg za čitanje (`Files.Read.All` i `User.Read` za Graph, `drive.file` za Drive), bez osvježavajućeg tokena. Nudi se i čita samo verzija koju je spremio povezani račun (D-198 t. 5): Graph `lastModifiedBy.user.id` uspoređuje se s `/me` u memoriji, Drive daje `lastModifyingUser.me`; identitet se ne sprema ni ne vraća, a verzija suradnika je „ne postoji”. Microsoft je isključen i uz varijable okoline (`APPROVED_PROVIDERS` u `config.ts`) dok vlasnik ne odluči: Graph nema delegirani opseg ograničen na odabranu datoteku. Port daje stranicu pristanka (`authorizationUrl`), razmjenu koda (`exchangeCode`), popis verzija (`listVersions`, najviše 200 najnovijih po punom vremenu pružatelja, najnovije prvo; vrijeme se tek potom odreže na cijelu UTC minutu), čitanje jedne verzije (`readVersion`, najviše zadani broj bajtova; Google dokument kao DOCX izvoz; za datoteku spremljenu u Driveu samo revizije označene „zadrži zauvijek” i trenutna, jer Drive druge ne daje preuzeti, pa ih popis ni ne nudi) i povlačenje (`revoke`, samo Google ga nudi).

Port ne otvara vezu sam: sve ide kroz `fetch` koji preda pozivatelj (`createCloudDrive(config, fetch)`), pa testovi koriste lažnog pružatelja, a pravi `fetch` daje samo ulazna točka. Preusmjerenje preuzimanja slijedi se jednom, samo na navedene hostove i bez tokena. Odgovor pružatelja nikad ne ulazi u grešku ni zapis; ishodi su zatvoreni kodovi (`not_connected`, `not_found`, `invalid`, `too_large`, `unavailable`).

Konfiguracija je samo iz okoline (`cloudDriveConfigOf(env)`): `CLOUD_IMPORT_MICROSOFT_CLIENT_ID` i `CLOUD_IMPORT_MICROSOFT_CLIENT_SECRET` (uz neobavezni `CLOUD_IMPORT_MICROSOFT_TENANT`, zadano `organizations`), te `CLOUD_IMPORT_GOOGLE_CLIENT_ID` i `CLOUD_IMPORT_GOOGLE_CLIENT_SECRET`. Pružatelj bez para varijabli je isključen; pola para je problem pokretanja (`cloudDriveProblems`) koji imenuje varijablu, nikad vrijednost.

## Tko ga zove

`http` (rute `server/http/cloud-import`).

## Koje podatke dira

Ništa trajno. Token i bajtovi verzije postoje samo tijekom poziva.

## Što izvozi

`createCloudDrive`, `cloudDriveConfigOf`, `cloudDriveProblems`, `CLOUD_DRIVE_VARIABLES`, `DEFAULT_MICROSOFT_TENANT`, `MICROSOFT_SCOPE`, `GOOGLE_SCOPE`, `MAX_CLOUD_VERSIONS`, `fileRefParts`, `wholeMinuteOf`, `DOCX_TYPE`, `GOOGLE_DOCUMENT_TYPE` i tipove porta.

## Što ne smije uvoziti

Ništa iz drugih područja (karta §2); samo `node:crypto` za PKCE. Ne čita okolinu ni globalni `fetch` (`no-network.test.ts`).

## Prekidač ustanove po izvoru (PROC-DRIVE-PREKIDAC-SRV)

Izvor (`google`, `microsoft`) je dostupan samo kad su istodobno ispunjena dva uvjeta: poslužitelj ima OAuth klijenta (`config.ts`) i ustanova je izvor uključila. Zadano je isključeno: ustanova bez datoteke, s neispravnom datotekom ili u produkcijskoj slici (bez `config/`) ne nudi nijedan izvor. Postavka je `config/faculties/<fakultet>/import-sources.json` (`institution-sources.ts`, zatvoren oblik `ductura-import-sources-v1`, čita se jednom pri izgradnji kompozicije); mijenja se kao i prekidač AI-ja (OC-1), samo pregledanim PR-om. HTTP rute (`server/http/cloud-import`) uz to provjeravaju ustanovu sesije; isključen izvor je 503 `cloud_import_disabled`, a `providers` ga vraća kao `enabled: false`. Odjava ostaje dostupna.
