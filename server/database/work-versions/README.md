# Verzije rada

Port popisa verzija jednog rada (SRV-9A, Ductus#2028): spremljene točke dokumenta i predaja, najnovije prvo, stranicu po stranicu. Popis je ulaz za usporedbu i reprodukciju (Ductus `docs/PRODUCT.md` §5 pravilo 7, N-11 u `docs/design/ductura/m7-reference-b`); student rada i nastavnik zadatka dobivaju isti popis (pravilo 5).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

## Što radi

`createWorkVersionsReader(withActor)` daje čitača `(token, documentId, beforeRevision)` koji u jednoj transakciji poziva `app.read_work_versions($1, $2::bigint)`:

- pristup odlučuje baza istim odnosom kao reprodukcija (`collaboration.document_scope` i `collaboration.actor_role`): vlasnik rada ili nastavnik zadatka; svako odbijanje i nepostojeći rad su jedan redak `not_found` (C-23);
- čitanje nastavnika upisuje redak dnevnika pristupa u istoj transakciji;
- verzija je `checkpoint` ili `submission`, s revizijom i vremenom na cijelu minutu (D-24); predaja još nosi je li došla nakon roka. Nema teksta, hasha, id-a predaje ni točnog vremena;
- spremljene točke presječene su predanom revizijom kao u reprodukciji;
- stranica ima najviše `WORK_VERSIONS_PAGE_SIZE` (200) verzija; funkcija vraća jedan redak više kad ih ima još, a stranica tada završava prije revizije tog retka, pa se revizija nikad ne dijeli na dvije stranice. `nextBeforeRevision` je kursor sljedeće stranice;
- nađena stranica u polju `withheld` nosi jesu li imena zadatka skrivena; što se tada izostavlja, odlučuje `server/evidence/versions`;
- rad bez ijedne verzije je jedan redak `empty`.

Ishodi su vrijednosti, ne iznimke: ZD401 `unauthenticated`, kursor koji nije `null` ni cijeli broj od barem 2 `invalid_input` (prije baze), redak koji port ne može potvrditi `unavailable` za cijelu stranicu; sve ostalo se baca. Testovi: `work-versions.test.ts`.

## Potvrda prikazane revizije

Na prvoj stranici `work.versions.get` klijent može poslati zaglavlje `ductus-shown-state` u obliku `live:<hash>` ili `submitted:<hash>`. Vrijednost je sažetak prikazanih bajtova iz ETag-a bez navodnika, zapisan sa 64 mala heksadecimalna znaka. Uz valjan upit odgovor 200 u zaglavlju `ductus-shown-revision` nosi broj prve prikazane verzije ili `unknown`. Izostanak zaglavlja kod starijeg poslužitelja ne potvrđuje reviziju. Tijelo popisa i kanal uživo ostaju isti.

Uz `ductus-shown-revision` isti odgovor nosi i zaglavlje `ductus-comment-state: 1`. Ono znači da ovaj poslužitelj prima `ductus-shown-state` i pri slanju novog komentara. Zaglavlja nema kad upit traži stariju stranicu (`beforeRevision`), kad `ductus-shown-state` nedostaje ili nije valjan, kad odgovor nije 200 i kod starijeg poslužitelja. Vrijednost ne ovisi o tome je li revizija potvrđena: može stajati i uz `unknown`, a tada klijent nema reviziju na koju bi vezao komentar.

Kad je zaglavlje prisutno i revizija poznata, klijent uz novi komentar šalje isti `ductus-shown-state` i `revision` s tim brojem. `collaboration.guard_shown_comment` tada u transakciji upisa provjerava da je prikazani tekst još trenutačan; ako nije, odgovor je 409 i komentar se ne sprema. Neispravno zaglavlje, zaglavlje uz drugu radnju ili bez `revision` daje 422. Bez zaglavlja komentar se sprema kao prije.

`app.read_shown_versions` poziva `app.read_work_versions` s postojećim ovlastima, ograničenjem predaje i bilježenjem pristupa. Za nacrt traži podudarnost s objavljenim prikazom uživo i spremljenom točkom trenutačne revizije. Ako je nakon A spremljen B i A se ponovo pojavi uživo, rezultat ostaje nepoznat do potvrde novog A. Potvrđena je trenutačna podudarna verzija u trenutku provjere. Sam sadržaj ne određuje vrijeme prvog prikaza. Kod predaje vrijedi samo točka aktivne predaje, čak i ako kasniji nacrt ima isti sadržaj.

## Ovisnost

Funkciju `app.read_work_versions` piše traka migracija (S-B); prijedlog potpisa je na Ductus#2028 (c.7041207655). Dok je nema, poziv baca grešku baze, a ruta odgovara 503.

## Tko ga zove

Ruta popisa verzija (`server/evidence/versions/`, sljedeći korak) preko `server/database/index.ts`.

## Koje podatke dira

Ništa izravno: samo `app.read_work_versions` glavne baze. Korisnik i ustanova dolaze samo iz sesije.

## Što izvozi

`createWorkVersionsReader`, `pageOf`, `versionOf`, `WORK_VERSIONS_PAGE_SIZE` i tipove `WorkVersionsItem`, `WorkVersionsPage`, `WorkVersionsReader`.

## Što ne smije uvoziti

Ništa osim tipa `WithActor` iz `server/database` (karta servera).
