# server/domain/bibliography-import

Uvoz i izvoz literature rada (SRV-LIT-UVOZ): datoteke iz Zotera i Mendeleya u BibTeX-u, RIS-u i CSL-JSON-u. Čiste funkcije bez I/O-a; bez Zotero API ključeva, samo datoteka koju student pošalje.

- `parseBibliography(format, text, today)` čita datoteku u zapise izvora (`SourceDraft`, bez id-a) uz DOI, ISBN i oznaku „bez godine”. Svaki zapis prolazi `validateSources` dokumenta; što ne prođe, vraća se kao odbijanje sa zatvorenim razlogom (`missing_title`, `missing_author`, `missing_field`, `unsupported_type`, `invalid_record`), bez teksta unosa. Ništa se ne skraćuje šutke.
- `serializeBibliography(format, sources)` piše popis izvora u istom obliku; ono što se zapiše, čita se natrag kao isti zapisi (test).
- `findDuplicate` traži izvor koji već postoji: isti DOI (u jednom zapisu: malim slovima, bez `doi.org`), inače isti naslov (slova i brojke, bez velikih slova i dijakritika).
- Pretpostavke: izvor bez mjesta i nakladnika dobiva „b. m.” i „b. n.” (pri izvozu se izostavljaju); bez godine vrijedi `undated` i godina datuma uvoza; mrežna stranica bez datuma pristupa dobiva datum uvoza; poglavlje bez urednika odbija se (`missing_field: editors`).
- Imena osoba u BibTeX-u: izvoz piše `{Prezime}, {Ime}`, svaki dio u svojim zagradama, pa zarez, riječ „and” i razmak u dijelu imena ostaju u tom dijelu i nakon ponovnog uvoza. Uvoz dijeli ime na zarezima izvan zagrada; kod „Prezime, Jr, Ime” sve prije zadnjeg zareza je prezime (zapis nema polje sufiksa), a „and others” nije osoba. RIS nema grupiranje: zarez u prezimenu čita se na prvom zarezu (granica formata).
- `judgeCandidate(candidate, existing)` (SRV-LIT-UVOZ-ATOM) odlučuje o jednom unosu prema popisu kakav je sada: ponavljanje (DOI, inače naslov) ima prednost pred granicom, a popis na `MAX_DOCUMENT_SOURCES` ne prima ništa novo (`list_full`). Uvoznik ga zove za svaki unos u transakciji koja drži zaključavanje popisa rada (isto kao `save_work_source`), nad popisom pročitanim pod njim (`server/database/work-sources`). `planImport` odlučuje isto za cijelu datoteku odjednom.
- Najviše 500 unosa po datoteci (`MAX_IMPORT_ENTRIES`).

Ništa ne ocjenjuje i ne blokira predaju (D-222).
