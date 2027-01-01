# server/http/work-sources

Izvori rada preko HTTP-a (SRV-7C, Ductus#2028, val 7 „Citati i izvori”). Ugovor je `server/contracts/routes/student-sources.ts`, tablica i RPC-ovi su SRV-7B (`institution.work_source`, `work_sources`, `save_work_source`, `delete_work_source`).

## Što radi

`createWorkSourceRoutesFor({ withActor })` daje sedam ruta za studenta:

- `GET /api/v1/student/assignments/{assignmentId}/sources`: popis izvora vlastitog rada, najstariji prvi. Sadrži i izvore koje je nastavnik preporučio ili zahtijevao (`requirement`: čitanje preporučenih i obveznih izvora zadatka).
- `PUT /api/v1/student/assignments/{assignmentId}/sources/{sourceId}`: dodaje izvor ili mijenja vlastiti (isti `sourceId`, koji klijent bira i koji mora biti jednak `record.id`). Tijelo je `{record, doi?, isbn?, undated?}`.
- `DELETE /api/v1/student/assignments/{assignmentId}/sources/{sourceId}`: uklanja vlastiti izvor, 204.
- `GET /api/v1/student/assignments/{assignmentId}/source-records` i `PUT .../source-records/{sourceId}` (ED-POB-26-SRV): isti popis sa zapisom kakav drži dokument v5 (`WorkSourceRecordV5`; ugovor v5, odjeljak 2.12). Obavezni su samo `id`, `type` i `title`; DOI i ISBN su u zapisu, a izvor „b. g.” nema `year`. `missing` nabraja polja koja nedostaju. Tijelo `PUT` je `{record}`.
- `GET /api/v1/student/assignments/{assignmentId}/source-entries` i `PUT .../source-entries/{sourceId}` (ED-FAK-04-SRV): isto za svih petnaest vrsta dokumenta v5 (`WorkSourceEntryRecord`; ugovor v5, odjeljak 2.12.1). `hasStyleRule: false` znači da stil za vrstu nema pravilo, pa ispis ne slijedi pravilo stila ni fakulteta. Vrsta iz `SOURCE_TYPES_NOT_WRITTEN` se čita, ali `PUT` je odbija (422) dok je web ne prima.

Rute `sources` i `source-records` izostavljaju izvor dodane vrste i ne prepisuju ga (404); `DELETE` uklanja izvor svake vrste.

Izvor koji zapis v2 ne može držati (nepotpun ili s poljem iz v5) prve dvije rute ne vraćaju i ne prepisuju (404). Zapis iz `source-records` i `source-entries` smije samo u rad u formatu v5.

Sesija sama određuje studenta. Za nepostojeći ili tuđi rad i za pokušaj izmjene ili uklanjanja nastavnikova izvora API vraća 404. Nevaljana sesija daje 401. Nevaljan zahtjev za spremanje ili prekoračenje granice od 500 izvora daje 422. Neočekivana pogreška daje 503. Samo uspješan zapis (PUT 200, DELETE 204) broji aktivnost sesije.

## Postoji li izvor u katalogu

- `createWorkSourceCheckRouteFor` (`POST .../sources/{sourceId}/check`, NF-IZVORI-PROVJERA): izvor s DOI-jem ili ISBN-om; katalogu odlazi samo identifikator.
- `createWorkSourceExistenceRouteFor` (`POST .../sources/{sourceId}/existence`, SRV-LEKTA-REFERENCA-RUTA): izvor bez DOI-ja i ISBN-a. Iz spremljenog zapisa složi `referenceQuery` (naslov, prezimena ili naziv organizacije, godina ako izvor nije „b. g.”), pita Crossref i vraća presudu iz `server/domain/sources`: `found`, `probable`, `not_found`, `not_indexed`, uz `unchecked` (prekratak naslov) i `has_identifier` (izvor ima DOI ili ISBN; ništa ne odlazi). Bez postotka; ishod je „nije pronađeno”, nikad „izmišljeno”. Nakladnik, mjesto i časopis služe samo prepoznavanju domaćeg izvora i ne odlaze.

Obje rute imaju isto pravo i ista vrata: student nad vlastitim radom, samo lokalni lažni OIDC u razvoju i demo-fakultet (D-201, D-232). Za tuđi rad ili nepostojeći izvor 404 bez vanjskog poziva; ništa se ne sprema.

## Provjera zapisa

Rukovatelj provjerava `record` prema `WorkSourceRecord` iz ugovora i uspoređuje njegov ID s putanjom. Za `source-records` vrijedi `WorkSourceRecordV5`, a u adapteru pravila v5. Adapter `createWorkSources` iz SRV-7B provodi punu provjeru sheme dokumenta (`validateSources`) i kontrolne znamenke ISBN-a prije poziva RPC-a. DOI mora biti zapisan malim slovima, a ISBN bez razdjelnika.

## Testovi

`check.integration.test.ts` i `existence.integration.test.ts` pokrivaju ishode, točno ono što odlazi katalogu, 404 bez poziva, vrata (403/503), 429 i kvar kataloga (503).

Test `work-sources.integration.test.ts` otvara HTTP poslužitelj sa stvarnim adapterom SRV-7B i simuliranim `withActor`. Pokriva dodavanje, izmjenu, ponovno čitanje i uklanjanje, obje oznake izvora nastavnika, odbijanja prije poziva RPC-a, pogreške pristupa i neočekivani odgovor baze.

## Uvoz i izvoz literature (SRV-LIT-UVOZ)

`bibliography.ts` montira dvije rute na `/api/v1/student/assignments/{assignmentId}/bibliography` i po jednu na `.../bibliography-records` i `.../bibliography-entries`:

- `POST` (`student.work-sources.import.post`): tijelo `{ format, text }` (`bibtex`, `ris`, `csl-json`; do 500 000 znakova, do 500 unosa). Datoteka se čita u memoriji i ne sprema. Plan uvoza ([`server/domain/bibliography-import`](../../domain/bibliography-import/README.md)) odlučuje što se dodaje, što je duplikat (isti DOI, inače isti naslov, i prema popisu i prema ranijem unosu u datoteci) i što je odbijeno sa zatvorenim razlogom, bez teksta unosa. Svaki novi izvor sprema se istim adapterom i RPC-om kao ručno dodan (`createWorkSources.importSource`), jedan po jedan: nakon 503 ponovno slanje iste datoteke preskače već spremljeno kao duplikate. Datoteka koja se ne može pročitati, prazna ili s više od 500 unosa je 422 i ništa se ne sprema.
- `POST .../bibliography-records` (`student.work-source-records.import.post`, ED-POB-26-SRV): isto tijelo, granice i odgovori, ali unos ostaje onakav kakav ga drži dokument v5: dovoljni su naslov i poznata vrsta, a `missing` navodi polja kojih nema (`createWorkSources.importRecord`).
- `POST .../bibliography-entries` (`student.work-source-entries.import.post`, ED-FAK-04-SRV): isto kao `bibliography-records`, a unos vrste koju ima samo v5 (završni rad, propis, sudska odluka, norma, skup podataka i ostale) postaje izvor te vrste (`createWorkSources.importEntry`). Dok je vrsta u `SOURCE_TYPES_NOT_WRITTEN`, unos se čita kao na ruti `bibliography-records`.
- `GET` (`student.work-sources.export.get`): upit `format` (obavezan, točno jedan) vraća `{ format, fileName, count, text }` za cijeli popis rada, uključujući preporučene i obvezne izvore nastavnika te nepotpune izvore i one s poljima koja ima samo v5. Samo čitanje.

Put je `bibliography`, a ne `sources/...`, jer router ne dopušta doslovan segment uz `{sourceId}`. Tuđi ili nepostojeći rad je 404 (isti odgovor kao za popis). Bez Zotero API ključeva i bez vanjskih poziva.

Test: `bibliography.integration.test.ts`.
