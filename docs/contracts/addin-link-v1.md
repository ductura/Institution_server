# Dodatak za Word i proširenje za LibreOffice v1

Zadatak: PROC-DODATAK-SRV `dodatak-word-libreoffice-prijem` (nalog orkestratora na Ductus#2064, c.7529435869; odluka vlasnika 8. 12. 2026., c.7529298726). Status: **aditivno, unatrag kompatibilno** (API 1.253.0). Temelj: Ustav v1.13 (8. 12. 2026.), C-14 „Rad pisan izvan Ducture”, C-45 i N-1.

Baza je `20261221790000_addin_link.sql` (tablice `institution.addin_link` i `institution.addin_record`, RPC-ovi `app.addin_*`), pgTAP `db/main/tests/326-addin-link.sql` i retci u matrici `030`. Rute su u `server/http/addin-link/` (`createAddinLinkRoutesFor`), spremište u `server/database/addin-link/`. Lažni dev server ih odgovara iz memorije (`packages/test-fakes/dev-server/addin-link-routes.ts`).

## Načela

- **Jedan dokument rada.** Rad je zadatak i njegov student. Student poveže jedan dokument rada s dodatkom; rad ima najviše jednu živu vezu.
- **Samo ono što ugovor nabraja.** Dodatak šalje snimku stanja povezanog dokumenta (cijeli tekst, u razmacima i pri spremanju) i činjenicu lijepljenja s duljinom. **Nikad** tipke, sadržaj međuspremnika, druge dokumente, druge programe, zaslon ni kameru. Tijela su zatvorena: svako drugo polje je `422 invalid_input`.
- **Izvor je uvijek označen (C-45).** Sve što stigne iz dodatka nosi `source`: `addin_word` ili `addin_libreoffice`. To je zasebna klasa podataka: ništa se ne upisuje u promjene podrijetla, raspone ni revizije editora, pa se ništa iz dodatka ne prikazuje kao pisanje u Ducturi.
- **Student vidi sve što je poslano i može prekinuti vezu.** Popis svih zapisa svih veza rada, svaki zapis s tekstom, i prekid veze koji odmah gasi kod i token. Primljeni zapisi ostaju i student ih i dalje čita.
- **Pristup iz odnosa (C-23).** Samo student rada (student kolegija zadatka ili student mentorstva zadatka). Tuđi rad, nepoznat i neispravan identifikator daju isti `404`. Odnos je otvoreno članstvo u kolegiju ili otvoreno mentorstvo; kad završi, student više ne može ni stvoriti vezu, ni upariti, ni slati, ni čitati zapise ovim rutama. Veza vrijedi dok traje odnos u kojem je stvorena: nakon povratka student povezuje rad iznova. Vlastitu vezu može prekinuti i nakon kraja odnosa.
- **Kod i token nisu prijava (D-09).** Kod za uparivanje (8 znakova, 10 minuta, jednokratan) i token veze (32 slučajna bajta, base64url) nastaju na serveru, prikazuju se jednom i u bazu idu samo kao SHA-256. Token ne otvara sesiju i ništa ne čita; samo dodaje zapise jednom povezanom radu.
- **Samo izmišljeni podaci do pravnog mišljenja i DPIA** (Ustav v1.13). Prijem je uključen samo u lokalnoj, CI i staging izgradnji (`addinReceptionMounted`); u produkciji su rute montirane, ali isključene: odgovaraju `404` (zapisi `401`) i ne diraju bazu.

## Rute

| ID rute                     | Metoda   | Putanja                                                               | Pristup         |
| --------------------------- | -------- | --------------------------------------------------------------------- | --------------- |
| `student.addin-link.post`   | `POST`   | `/api/v1/student/assignments/{assignmentId}/addin-link`               | `student_owner` |
| `student.addin-link.get`    | `GET`    | `/api/v1/student/assignments/{assignmentId}/addin-link`               | `student_owner` |
| `student.addin-link.delete` | `DELETE` | `/api/v1/student/assignments/{assignmentId}/addin-link`               | `student_owner` |
| `student.addin-record.get`  | `GET`    | `/api/v1/student/assignments/{assignmentId}/addin-records/{recordId}` | `student_owner` |
| `addin.pair.post`           | `POST`   | `/api/v1/addin/pair`                                                  | `anyone`        |
| `addin.records.post`        | `POST`   | `/api/v1/addin/records`                                               | `anyone`        |

- `student.addin-link.post` (bez tijela): `201 {code, link}`. Kod na čekanju ili istekli kod rada zamjenjuje se novim; uparena živa veza je `409 conflict` (student je prvo prekine).
- `student.addin-link.get`: `{link, records, recordCount}`; `link` je živa veza ili `null`, `records` najviše 500 najnovijih zapisa bez teksta, `recordCount` broj svih.
- `student.addin-link.delete` (bez tijela): `{link}` u stanju `revoked`; bez žive veze `404`.
- `student.addin-record.get`: zapis s `text` (cijeli tekst snimke; `null` za lijepljenje).
- `addin.pair.post`: `{code, application: "word"|"libreoffice"}`, do 1 KiB. Kod se piše velikim slovima, razmaci i crtice se zanemaruju. Odgovor `{token, linkId, assignmentId, source}`. Nepoznat, istekao, iskorišten ili opozvan kod je jedan `404`.
- `addin.records.post`: `Authorization: Bearer <token>`, tijelo `{kind: "snapshot", trigger: "interval"|"save", text}` ili `{kind: "paste", characters}`, do 4 MiB. Snimka ima najviše 1 000 000 kodnih točaka, bez osamljenog surogata i bez NUL znaka. Obje granice vrijede: granica kodnih točaka dostižna je za svaki tekst u neescapeanom UTF-8 (najviše 4 B po kodnoj točki), pa dulja snimka stane u 4 MiB i dobiva `422 invalid_input`; tekst s mnogo JSON escapea prije dosegne 4 MiB i dobiva `413`. Druga snimka iste veze unutar 10 sekundi je `429 too_many_attempts`. Odgovor `201 {recordId, source, receivedAt}`.

Oblik veze: `{linkId, state: "pending"|"expired"|"paired"|"revoked", source, codeExpiresAt, createdAt, pairedAt, revokedAt}`. Oblik zapisa: `{recordId, linkId, kind, trigger, characters, source, receivedAt}`; `characters` je za snimku broj kodnih točaka teksta (broji baza), za lijepljenje prijavljena duljina.

## Prekid potvrđene veze

Prvo objaviti poslužitelj na svim instancama, zatim web. Uspješan odgovor na `student.addin-link.get` nosi zaglavlje `Ductura-Link-Guard: 1`. Studentska stranica `AddinWordPage` prije prekida provjerava podršku i u zahtjevu `DELETE` šalje jedno zaglavlje `Ductura-Expected-Link-Id` s UUID-om veze koju je student potvrdio. Posrednik mora proslijediti oba zaglavlja.

Neispravno ili ponovljeno zaglavlje daje `404 not_found`. Ako je netko u međuvremenu zamijenio vezu, poslužitelj provjerava identifikator promijenjenog retka unutar transakcije, poništava promjenu i vraća isti odgovor. Stari klijenti bez zaglavlja i dalje prekidaju trenutačnu vezu. To ograničenje vrijedi i ako posrednik ukloni zaglavlje zahtjeva.

## Provjera izvora (origin)

Dvije rute dodatka nisu na popisu provjere `Origin` (`ADDIN_ROUTES` u `server/http/mutation-request.ts`, zatvoren popis vezan testom uz ugovor): proširenje za LibreOffice nije preglednik i ne šalje `Origin`, a nijedna od njih ne čita kolačić, pa zahtjev s tuđe stranice ne dobiva ništa što izravan zahtjev nema. Studentove rute ostaju pod punom provjerom. Okno dodatka za Word poslužuje se s izvora Ducture, pa ne treba CORS.

## Kodovi grešaka

| Status | Kod                      | Kada                                                                  |
| ------ | ------------------------ | --------------------------------------------------------------------- |
| 401    | `unauthorized`           | studentove rute bez žive sesije; zapisi bez valjanog tokena žive veze |
| 404    | `not_found`              | nije student rada, nema žive veze, nepoznat zapis ili kod             |
| 409    | `conflict`               | novi kod dok je veza uparena                                          |
| 415    | `unsupported_media_type` | tijelo dodatka nije `application/json`                                |
| 400    | `invalid_json`           | tijelo nije JSON                                                      |
| 422    | `invalid_input`          | polje izvan ugovora, upit na čitanju, snimka koju baza ne može držati |
| 429    | `too_many_attempts`      | druga snimka iste veze unutar 10 s                                    |
| 503    | `unavailable`            | baza ne odgovara ili odgovor nije po ugovoru                          |

Stanje i promjene imaju i zajedničke greške zaštite tijela (`MUTATION_GUARD`); rute dodatka bez triju grešaka izvora.

## Poznate granice

- Nastavnički prikaz onoga što je dodatak poslao nije dio ovog koraka; zapise čita samo student.
- Rok čuvanja snimki nije određen; određuje ga DPIA prije stvarnih studenata.
- Pogađanje koda ograničava opće ograničenje broja zahtjeva po IP-u (korak 4) uz 31^8 mogućih kodova i 10 minuta valjanosti; zasebnog brojača pokušaja nema.
- Sam dodatak za Word i proširenje za LibreOffice nisu u ovom repou.
