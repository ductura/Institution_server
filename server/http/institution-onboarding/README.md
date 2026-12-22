# institution-onboarding

Uvođenje nove ustanove (NF-O-USTANOVE-SRV, Ductus#2071): operater kroz `/api/v1/ops` umjesto ljuske.

- `GET /api/v1/ops/institutions`: operaterov popis ustanova (po slugu) i dnevnik uvođenja.
- `POST /api/v1/ops/institutions`: operater stvara ustanovu (naziv, AAI domena `hrEduPersonHomeOrg`, mjesta po ulozi, referenca zahtjeva); izdavatelj je serverov AAI@EduHr (`OIDC_ISSUER`).
- `POST /api/v1/ops/institutions/{slug}/administrators`: prvi administrator na pisani zahtjev ustanove (PRODUCT §6); dok je drugi administrator na dužnosti, 409.
- `PUT /api/v1/ops/institutions/{slug}/branding`: znak odabrane ustanove, uz referencu zahtjeva.
- `GET /api/v1/institution/onboarding`: potvrđeni administrator čita dnevnik vlastite ustanove, bez operatera.

Operaterske putanje prolaze korake 3 i 8 (mreža, popis operatera, drugi faktor), a baza odbija račun bez operaterskog retka na snazi. Svaka promjena ide kroz operaterski trag (SIG-OPERATER-TRAG) i u `audit.institution_onboarding_event` (samo dodavanje). Operater ne dobiva pristup sadržaju. Interna ruta `POST /internal/v1/institutions` (montira je `server/server.ts`) od ARH-B5 je tanki ulaz u istu domensku funkciju `identity.create_institution`: traži postojeći račun operatera na snazi koji nije administrator aplikacije (`operatorSubject`, isti predikat `identity.operator_aps_allowed` kao za kod prijave u Aplication_server) i referencu zahtjeva, a stvorena ustanova dobiva isti redak u dnevniku, sa `source = aps` (operaterski put piše `ops`). Kod `aps` operatera je naveo Aplication_server, a ovaj server nije vidio njegovu sesiju. `GET /api/v1/ops/institutions` još ne vraća `source`: ostaje u revizijskoj tablici dok web ne nauči to polje. Zato `operatorSubject` mora doći iz prijave tog operatera i nikad ne smije biti stalna vrijednost iz konfiguracije. Ponovljeni zahtjev prepoznaje se po oznaci ustanove i podacima, ne po `requestRef`: isti podaci uz drugu referencu daju 200, a u dnevniku ostaje referenca stvaranja. Datoteka ustanova ostaje.
