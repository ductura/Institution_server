# server/domain/bibliography-import

Uvoz i izvoz literature rada (SRV-LIT-UVOZ): datoteke iz Zotera i Mendeleya u BibTeX-u, RIS-u i CSL-JSON-u. Čiste funkcije bez I/O-a; bez Zotero API ključeva, samo datoteka koju student pošalje.

- `parseBibliography(format, text, today)` čita datoteku u zapise izvora (`SourceDraft`, bez id-a) uz DOI, ISBN i oznaku „bez godine”. Svaki zapis prolazi `validateSources` dokumenta; što ne prođe, vraća se kao odbijanje sa zatvorenim razlogom (`missing_title`, `missing_author`, `missing_field`, `unsupported_type`, `invalid_record`), bez teksta unosa. Ništa se ne skraćuje šutke.
- `serializeBibliography(format, sources)` piše popis izvora u istom obliku; ono što se zapiše, čita se natrag kao isti zapisi (test).
- `findDuplicate` traži izvor koji već postoji: isti DOI (u jednom zapisu: malim slovima, bez `doi.org`), inače isti naslov (slova i brojke, bez velikih slova i dijakritika).
- Pretpostavke: izvor bez mjesta i nakladnika dobiva „b. m.” i „b. n.” (pri izvozu se izostavljaju); bez godine vrijedi `undated` i godina datuma uvoza; mrežna stranica bez datuma pristupa dobiva datum uvoza; poglavlje bez urednika odbija se (`missing_field: editors`).
- `exportBibliography(format, sources)` je izvoz: datoteka iz `serializeBibliography` ili `null` kad bi bila dulja od granice uvoza, pa izvezena datoteka nikad nije prevelika za ponovni uvoz.
- Najviše 500 unosa po datoteci (`MAX_IMPORT_ENTRIES`). Granica teksta `MAX_IMPORT_TEXT_LENGTH` (33 000 000 UTF-16 jedinica) izvedena je iz najšireg izvoza: 500 poglavlja s 50 autora i 20 urednika, svako polje najdulje, znakovi od dvije jedinice; to je 32 948 503 jedinice u CSL-JSON-u (BibTeX i RIS su kraći). Jedino dulje kodiranje je tilda u BibTeX-u (17 jedinica); takav izvoz preko granice se odbija. Test: `bibliography-export-limit.test.ts`.

Ništa ne ocjenjuje i ne blokira predaju (D-222).
