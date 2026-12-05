# server/external/anchor

Područje iz [karte servera](../../../docs/server-map.md).

## Što radi

Objava dnevne kontrolne točke izvan naše infrastrukture i supotpis svjedoka (EVID-JAVNO-SIDRO). Odredište i svjedoke otvara vlasnik; u repou nema nijedne adrese, ključa ni tokena, pa dok ih operater ne postavi ništa se ne objavljuje i nijedan svjedok se ne pita.

- `parseAnchorConfig` (`config.ts`) čita vrijednosti operatera: adresu odredišta (`publishUrl`, samo `https:`, bez korisnika, upita i fragmenta; kosa crta na kraju se skida), neobavezan token za odredište i popis svjedoka kao JSON `[{ "vkey": "<verifier key>", "url": "https://…" }]` (najviše `MAX_ANCHOR_WITNESSES`, 8). Svjedoci bez odredišta, token bez odredišta, neispravna adresa i ponovljeno ime svjedoka su `invalid` s imenom problema, nikad s vrijednošću. Ime svjedoka je dio ključa prije prvog `+`; sam ključ (C2SP vkey, `cosignature/v1`) provjerava `parseWitnessVerifierKey` iz `server/evidence`, koji zove sastavljač.
- `createWitnessClient` (`http.ts`) govori C2SP tlog-witness `add-checkpoint`: `POST <url>/add-checkpoint` s retkom `old <veličina>`, jednim base64 hashom dokaza konzistentnosti po retku, praznim retkom i potpisanom bilješkom. 200 daje bajtove redaka supotpisa točno kako su primljeni (najviše `MAX_WITNESS_RESPONSE_BYTES`; dekodira ih i provjerava `evidence`), 409 veličinu koju je svjedok zadnju supotpisao, a 400, 403, 404 i 422 zatvorene kodove (`witness_request_rejected`, `witness_key_unknown`, `witness_log_unknown`, `witness_proof_rejected`); sve ostalo je `witness_http_error`. Ime izvan konfiguracije se ne pita (`witness_not_configured`). Supotpis ovdje nije provjeren: provjerava ga posao u `server/evidence/daily-root`.
- `createNotePublisher` stavlja bilješku dana samo ako je još nema: `PUT <publishUrl>/<dan>.checkpoint` s `If-None-Match: *` i, ako je postavljen, `Authorization: Bearer`. 200, 201 i 204 znače objavljeno; 412 znači da odredište dan već drži, pa se drži pročita (`GET`, najviše `MAX_PUBLISHED_NOTE_BYTES`) i njegovi bajtovi vrate pozivatelju na provjeru. 401 i 403 su `publisher_unauthorized`, ostalo `publisher_http_error` ili `publisher_read_failed`.
- Svaki zahtjev ima vlastiti istek (`ANCHOR_REQUEST_TIMEOUT_MS`, 15 s) i signal posla, ne slijedi preusmjeravanje (token ne ide drugamo) i ne vraća tijelo ni poruku greške, samo kod (`*_timeout`, `*_unreachable`, `aborted`).
- `fetch` uvijek ubacuje pozivatelj; modul ne uvozi mrežne module i nema adresu (`no-network.test.ts`).

Testovi: `config.test.ts`, `http.test.ts` (lažni `fetch`), `no-network.test.ts`.

## Tko ga zove

Sastavljač radnika (`server/http/worker-composition.ts`) iz varijabli `WORKER_ANCHOR_PUBLISH_URL`, `WORKER_ANCHOR_PUBLISH_TOKEN` i `WORKER_ANCHOR_WITNESSES` gradi oba klijenta i predaje ih poslu dnevne kontrolne točke (`server/evidence/daily-root`, `anchor.ts`) kroz radnika `server/worker/daily-root`.

## Koje podatke dira

Ništa trajno. Svjedoku i odredištu ide samo potpisana bilješka (ishodište, veličina i korijen dnevnika s potpisima) i hashovi dokaza konzistentnosti; nijedan unos, ID ni osobni podatak. Zapis objave sprema posao u `server/evidence/daily-root`.

## Što izvozi

`parseAnchorConfig`, `anchorUrl`, `createWitnessClient`, `createNotePublisher`, `addCheckpointBody`, `decimalSize`, granice (`MAX_ANCHOR_*`, `MAX_WITNESS_RESPONSE_BYTES`, `MAX_PUBLISHED_NOTE_BYTES`, `ANCHOR_REQUEST_TIMEOUT_MS`) i tipove (`index.ts`).

## Što ne smije uvoziti

Ništa iz drugih područja. Ne uvozi ni `evidence`: oblik portova je napisan s obje strane, a dekodiranje i provjeru supotpisa radi `evidence`.
