# work-similarity

Rute provjere podudarnosti (PODUDARNOST-SRV, D-260): `GET` i `POST /api/v1/works/{documentId}/similarity` te `GET …/similarity/sources/{sourceId}`.

- **Isključeno po zadanom.** `config.ts` pušta provjeru samo u lokalnom razvoju s lažnom prijavom (`NODE_ENV=development`, `DUCTUS_AUTH_PROVIDER=fake-oidc`), uz `DUCTURA_SIMILARITY_URL` u vlastitoj mreži i `DUCTURA_SIMILARITY_SECRET` od barem 32 znaka, i samo za izmišljeni fakultet `demo-fakultet`. Drugdje `GET` odgovara `{state: "off"}`, a `POST` 503, i nijedan rad ne izlazi. Uključenje drugdje traži izmjenu koda nakon pravnog mišljenja (D-55), DPIA-e (D-257) i ugovora o pretrazi interneta.
- **Tko smije.** Odnos daje `server/database/work-similarity`. Student pita kad god želi, nastavnik samo za predani tekst; prije predaje dobiva `not_submitted` i ne saznaje je li student što provjeravao. Provjera prije predaje i provjera predane inačice imaju različite oznake prema servisu, pa se ne miješaju.
- **Što izlazi.** DOCX iste inačice kao kod `work.export.get`, bez slika, da se navodi i popis literature čitaju jednako.
- **Kopija izvora.** Tuđa stranica služi se pod `SOURCE_COPY_POLICY` (`server/http/security`): `sandbox` bez skripti, obrazaca i pristupa našoj domeni. Ruta tu politiku smije samo zatražiti, ne i napisati.
- Odgovor servisa provjerava se ugovorom prije slanja; drugačiji je 503.

- **Izuzimanje izvora.** Nastavnik predanog rada izuzima izvor s razlogom i može ga vratiti (`…/exclusions`, `…/exclusions/{id}/restore`). Naslov i adresa dolaze iz izvještaja, ne iz zahtjeva. `share.ts` računa udio bez izuzetih izvora samo iz izvještaja, bez nove pretrage.

- **Postavke po zadatku.** Nastavnik ih čita i sprema na `/api/v1/teacher/assignments/{assignmentId}/similarity-settings`; odnos se provjerava prije prekidača, pa tuđi zadatak daje 404 i kad je provjera isključena. Student ih dobiva uz `GET …/similarity`.

Testovi: `work-similarity.integration.test.ts`, `share.test.ts`.
