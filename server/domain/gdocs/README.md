# server/domain/gdocs

Čista pravila izvoza rada u Google Docs (SRV-GDOCS, Graditelj, Ductus#2071 c.7627669847). Bez I/O-a; HTTP adapter je `server/http/gdocs`.

- **Prekidač:** `GDOCS_ENABLED = false`. Uključuje ga samo vlasnik PR-om, kad je Googleov OAuth klijent u okolini (`CLOUD_IMPORT_GOOGLE_CLIENT_ID`, `CLOUD_IMPORT_GOOGLE_CLIENT_SECRET`; tajne su kod vlasnika, §6). Dok je isključen, rute odgovaraju 503 `gdocs_disabled`, a `gdocs.status.get` daje `enabled: false`.
- **Jedan zahtjev Driveu:** `gdocsUploadBody` gradi `multipart/related` tijelo (JSON metapodaci s imenom i vrstom `application/vnd.google-apps.document`, zatim bajtovi DOCX-a), pa Drive DOCX pretvara u Google dokument. Najviše 5 MiB (granica Driveova multipart uploada); granica dijelova je iz sigurnog skupa i ne smije se pojaviti u bajtovima.
- **Ime datoteke:** `gdocsExportName` uklanja kontrolne i bidi znakove i reže na 200 znakova.
- **Odgovor Drivea:** `gdocsUploadOutcome` prihvaća samo 200 s ispravnim ID-em datoteke i vrstom Google dokumenta; 401 je token koji Drive više ne prima (`not_connected`), sve ostalo je `unavailable`. Poveznica na dokument gradi se iz provjerenog ID-a (`gdocsDocumentUrl`), nikad iz Driveova odgovora.

Uvoz iz Google Docsa nema vlastitu logiku: to je postojeći uvoz iz oblaka s pružateljem `google` (`server/http/cloud-import`), koji Google dokument čita kao DOCX izvoz kroz postojeći DOCX uvoz.
