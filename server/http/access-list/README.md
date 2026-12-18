# server/http/access-list

PRISTUP-POPIS-SRV: mjesečni pregled tko ima koji pristup u ustanovi, za potvrđenog administratora ustanove. Jedan čitač (`server/database/access-list`) nad funkcijom `app.institution_access_list()` (migracija 20261224300000, pgTAP 391), koja odlučuje tko smije čitati (bez sesije ZD401, nitko osim potvrđenog administratora ZD403) i vraća samo ustanovu sesije.

- `GET /api/v1/institution/access-list` (`institution.access-list.get`): popis redaka, jedan po osobi i ulozi. Uloge: `admin`, `network_engineer` (imenovanje mrežnog inženjera), `teacher` (potvrđena uloga nastavnika). Svaki redak ima osobu (id i ime, bez OIB-a i e-pošte), ulogu, od kada je ima i tko ju je potvrdio ili imenovao (`null` za prvog administratora, kojeg imenuje operater). Redoslijed: administratori, mrežni inženjeri, nastavnici; unutar uloge prezime i ime (hr), osobe bez imena zadnje, pa id.
- `GET /api/v1/institution/access-list/export?format=csv` (`institution.access-list-export.get`): isti redci istim redoslijedom kao CSV (`;` kao razdjelnik, CRLF, BOM, zaštita od formula kao u izvatku zapisnika radnji), datoteka `popis-pristupa-<dan>.csv`.
- Upit popisa mora biti prazan, izvatku treba točno jedan `format=csv`; sve ostalo je 422 i baza se ne pita. Bez sesije 401, preko druge stranice 403, kvar ili redak izvan ugovora 503 (nikad kraći popis).
- Svako uspješno čitanje i svaki izvadak bilježe se jednom kao `log_read` na ustanovi u zapisniku radnji. Odbijanje se ne bilježi.
- Nije u popisu: administrator aplikacije (nema vezu s ustanovom) i vrijeme zadnje prijave ili aktivnosti (po odluci DAN-581 se ne čita ni ne pokazuje; ništa novo se ne prati).

Tvornica `createAccessListRoutesFor(main, options)` vraća oba puta; `server/server.ts` je montira.
