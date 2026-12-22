# import

Priključak baze za uvoz datoteke u rad (SRV-1803, M8.2 i M8.2b; migracija `20261202100000_import_event.sql`, ugovor [import-contract](../../../docs/adr/import-contract.md)). Jedan poziv je jedna `withActor` transakcija nad jednim RPC-om sheme `collaboration`: `import_gate` (smije li student vlasnik sada uvoziti), `prepare_import` (poslužitelj sprema manifest koji je sam izgradio) i `confirm_import` (idempotentna potvrda pregleda). Tko smije odlučuje baza; odgovor je zatvoren status, nikad poruka baze. Ne čita i ne piše evidenciju.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat. Popis uvoza tada izostavlja i ime datoteke.

`list` (SRV-F4-PM2-R14-SRV, 20261220390000): `collaboration.list_imports(document_id)` vraća metapodatke uvoza rada, najnoviji prvi, za studenta vlasnika i nastavnika zadatka; ostali dobivaju ZD403 (404). Stanje se izvodi kao u `confirm_import`. Red neočekivanog oblika je `unavailable`.

`createImportSizeContextReader` (UVOZ-VECI-PROJEKTNI-SRV): o čemu ovisi granica veličine uvoza, slug ustanove sesije (`app.current_institution_slug()`) i vrsta rada trenutačne verzije zadatka, za rad (`byDocument`, kao vlasnički upit `repository-package`) ili za zadatak (`byAssignment`). Samo čita, pod RLS-om u pozivateljevoj transakciji; tuđi ili nepoznat rad daje vrstu `null` (vrijedi zadana granica fakulteta), nikad grešku po kojoj bi se razlikovao. Neuspjeh ili red neočekivanog oblika je `unavailable`.

Potvrda i čitanje zapisa Studija prolaze kroz `collaboration.confirm_studio_import` i `collaboration.read_studio_import` u [migraciji](../../../db/main/migrations/20261226230000_studio_import.sql). Oznaka bloka jedinstvena je unutar rada. Ponovljena potvrda istog paketa vraća istu podjelu blokova. Novi izvoz ne prepisuje ranije zabilježenu povijest. Zapisi uvoza ostaju nepromjenjivi.
