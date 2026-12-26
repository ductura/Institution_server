# scripts/evidence-verify

Provjera potpisanog dnevnog korijena evidencije bez mreže i baze (SRV-1311; plan M3.9, B5).

```sh
node scripts/evidence-verify/index.ts --root root.json --entries entries.ndjson --public-key key.pem
# ili: pnpm evidence:verify --root root.json --entries entries.ndjson --public-key key.pem
```

- `root.json`: spremljeni zapis dana `{ day, root, count, keyId, signature }` (objekt `evidence-daily-root` iz pohrane).
- `entries.ndjson`: unosi tog dana, jedan JSON objekt `{ receiptId, acceptedAt, digest }` po retku, bilo kojim redoslijedom; prazni retci i CRLF su dopušteni.
- `key.pem`: javni Ed25519 ključ (SPKI PEM) kojim je dan potpisan.

Izlaz je kod 0 i redak `ISPRAVNO: …` kad je zapis potpisan tim ključem i obuhvaća točno te unose, inače kod 1 i redak `NEISPRAVNO: <kod>` (`DailyRootProblem` iz `server/evidence/daily-root` ili `usage`, `file_unreadable`, `file_too_large`). Izmijenjen, izbačen ili dodan unos i krivi ključ uvijek daju 1. Ulazni podaci se nikad ne ispisuju.

Provjera je ista funkcija koju posao koristi prije spremanja (`verifyDailyRoot`). Vanjski žig vremena (RFC 3161) nije dio ovog koraka. Testovi: `verify.test.ts` (i kao stvarni proces).

## Dnevna kontrolna točka v2: potpisana bilješka (M3.9-P05)

Od M3.9-P05 posao dana sprema potpisanu bilješku C2SP iz Ductusova ADR-a 2026-11-02 §5 t. 4 (format `ductura.evidence-daily-checkpoint.v2`). Zapisi v1 iznad ostaju čitljivi načinom `--root`.

```sh
node scripts/evidence-verify/index.ts --checkpoint checkpoint.json --entries entries.ndjson --public-key key.pem --origin <ishodište>
```

- `checkpoint.json`: spremljeni zapis `{ day, format, note }`; `note` su točni bajtovi bilješke (tri retka teksta: ishodište, veličina stabla, korijen u base64; prazan redak; potpisni redak `— <ime> base64(keyID ‖ potpis)`).
- `entries.ndjson`: **svi** unosi dnevnika do kraja tog dana (dnevnik je kumulativan, D-93), u istom obliku kao gore.
- `key.pem`: javni Ed25519 ključ kontrolne točke; `--origin`: ishodište dnevnika ustanove, zadano odvojeno od zapisa (kao ime u ključu provjeravatelja). U testovima `ductus.example/log`; stvarno ishodište čeka O1.

Izlaz je kod 0 i `ISPRAVNO: velicina stabla …, korijen …; dan … iz zapisa nije pod potpisom` ili kod 1 i `NEISPRAVNO: <kod>` (`DailyCheckpointProblem`: kodovi v1 te `origin_mismatch` i `signature_missing` kad bilješka nema potpisni redak s tim imenom i key ID-em izvedenim iz ključa). Potpis se provjerava nad točnim bajtovima teksta, bez prefiksa i bez SHA-256. Potpis bilješke pokriva ishodište, veličinu stabla i korijen, ali ne i dan: dan stoji uz bilješku u spremljenom zapisu, pa ga ispis navodi kao podatak iz zapisa, ne kao provjeren (vremenski žig nad bilješkom, ISTR-2 korak 3, tek će je vezati uz vrijeme). Zapis s kasnijim danom prolazi jednako; dan prije nekog unosa daje `entry_outside_day`. Ulazni podaci se nikad ne ispisuju. Testovi: `checkpoint.test.ts` (i kao stvarni proces; prazan dan je known-answer vektor iz Ductusova `docs/backend/evidencija.md` §4.1).

## Prenosivi zapis predaje (SRV-1312)

```sh
node scripts/evidence-verify/index.ts --record <mapa> [--keys <kljucevi.json>]
# ili: pnpm evidence:verify --record <mapa>
```

`<mapa>` je raspakirani ZIP iz `student.portable-record.get` (`prenosivi-zapis.zip`). Provjera je `verifyPortableRecord` iz `server/downloads/portable-record`: manifest i otisci svih datoteka, potpis potvrde predaje ključem iz `kljuc-potvrde.json`, otisak teksta `rad.json` prema `artifactSha256` potvrde (promjena jednog bajta teksta daje 1), a kad paket uključuje dnevni dokaz i potpis dnevnog korijena (`dnevni-korijen.json`, ključ `kljuc-dnevnog-korijena.pem`, isti format i potpisni ulaz kao gore) i Merkle dokaz (`merkle-dokaz.json`) za unos te potvrde. Provjera ne koristi mrežu ni bazu. Raspakirajte zapis u zasebnu mapu bez simboličkih poveznica.

### Potpisan popis datoteka (R-25)

Zapis formata v2 iz `student.portable-record-second.get` nosi i `potpis-popisa.json`: potpis poslužitelja nad bajtovima `manifest.json`. Datoteka promijenjena zajedno sa svojim retkom u manifestu, primjerice PDF, tada daje `list_signature_invalid`. U formatu v1 takvu promjenu PDF-a alat ne može otkriti, pa ispis kaže `popis datoteka nije potpisan`.

Popis mora potpisati ključ potvrde ili ključ koji je ustanova objavila. `--keys` prima spremljeni odgovor `evidence.log-keys.get` (`{ "keys": [ … ] }`), dobiven odvojeno od zapisa. Bez njega popis potpisan drugim ključem daje `list_key_unconfirmed`: to se događa i kad je poslužitelj promijenio ključ nakon predaje.

### Kako fakultet čita rezultat

Usporedite ispisanu oznaku predaje s onom na očekivanoj potvrdi. Alat koristi ključeve iz samog paketa. Prije pripisivanja potpisa ustanovi usporedite javne ključeve s onima koje je ustanova objavila neovisnim putem. Sama oznaka ključa nije dovoljna.

Sljedeći su retci točan izlaz zasebnih pokretanja programa u [testu s izmišljenom predajom](portable-record.test.ts). Svaka provjera čita svoju raspakiranu kopiju. Sačuvajte izvorni ZIP, a ispis spremite izvan provjeravane mape. Dodatna datoteka u mapi može izazvati `file_unexpected`.

**1. Bez dnevnog dokaza** (kod 0, standardni izlaz)

```text
ISPRAVNO: predaja c4a1e9d2-7b3f-4a65-8e0c-1f2d3b4c5a69, kljuc potvrde izmisljeni-kljuc, dnevni korijen jos nije zatvoren, popis datoteka nije potpisan
```

Potvrda i tekst prošli su provjeru. Redak opisuje stanje `pending` u toj kopiji. Alat ne pita poslužitelj je li dan u međuvremenu zatvoren. Trenutačna ruta za preuzimanje koristi `PENDING_DAILY_ROOT`.

**2. S priloženim dnevnim dokazom** (kod 0, standardni izlaz)

```text
ISPRAVNO: predaja c4a1e9d2-7b3f-4a65-8e0c-1f2d3b4c5a69, kljuc potvrde izmisljeni-kljuc, dnevni korijen 2026-11-20 (kljuc dnevni-kljuc-test), popis datoteka nije potpisan
```

Za ovu je kopiju test pripremio potpisani dnevni korijen i dokaz uključivanja. Alat je dodatno provjerio potpis korijena i pripadnost unosa ove potvrde stablu. Ponovnim pokretanjem alata nad prvom kopijom ne dobiva se taj dokaz.

**3. Nakon promjene jednog bajta u `rad.json` uz nepromijenjen manifest** (kod 1, standardni izlaz za pogreške)

```text
NEISPRAVNO: file_mismatch
```

Jedna od datoteka ne odgovara duljini ili otisku u manifestu. Iz same poruke ne zna se koja datoteka odstupa ni zašto. Sačuvajte kopiju i ponovite provjeru s izvornim preuzimanjem. Ostale razloge odbijanja navode `PortableRecordProblem`, `usage` i `file_unreadable`.

Za zapis nalaza upotrijebite [devet pitanja o kvaliteti zapisa predaje](../../server/downloads/portable-record/README.md#devet-pitanja-za-fakultet).

## Lanac rada iz vlastitog izvoza (IST-3)

```sh
node scripts/evidence-verify/index.ts --own-evidence evidencija.json --keys kljucevi-potvrda.json
```

Obje datoteke su iz raspakiranog paketa vlastitog izvoza (`evidencija.json` iz mape rada, `kljucevi-potvrda.json` iz korijena paketa). Provjeravaju se potpisi vlastitih potvrda i njihovo mjesto u lancu. Odsječci drugih članova tima navedeni su samo otiskom: redak ih broji, ali njihov sadržaj ne provjerava, i zbog njih provjera ne javlja kvar. Ključeve donosi sam paket; da su to ključevi ustanove, potvrđuje usporedba s objavljenim ključevima. Izlaz je kod 0 ili 1, kao gore. Testovi: `own-evidence.test.ts`.

## Lanac evidencije jednog rada (DAN-1563)

```sh
node scripts/evidence-verify/index.ts --chain <mapa> --public-keys kljucevi.json [--json]
# ili: pnpm evidence:verify --chain <mapa> --public-keys kljucevi.json --json
```

`<mapa>` sadrži `paket.json` i datoteke koje on imenuje (samo imena iz te mape, nikad putanje):

```json
{
  "format": "ductura-evidence-chain-v1",
  "segments": ["odsjecak-1.json", "odsjecak-2.json"],
  "receipts": ["potvrda-1.json", "potvrda-2.json"],
  "head": { "segmentHash": "<sha256 hex>", "segmentCount": 2 },
  "initialDocument": "dokument-0.json",
  "merkle": "merkle-dokaz.json"
}
```

- `segments`: spremljeni bajtovi segmenata redom lanca; `head` je glava koju je poslužitelj zabilježio (`null` za prazan paket).
- `receipts`: jedna potpisana potvrda v2 po segmentu, istim redom.
- `initialDocument`: kanonski početni dokument; `null` znači reviziju 0 formata prvog segmenta (`ductus-edit-steps-v1`, `-v3` ili `-v4`; `-v4` se čita nad dokumentom v4 od njegove revizije 0, kao svaki tekstualni rad otvoren od migracije 20261221230000_open_work_v4.sql), a za rad dokumenta v2 (prvi segment kreće od revizije 0 dokumenta v2, ili dani početni dokument ima `schemaVersion` 2) koraci `ductus-edit-steps-v1` čitaju se nad dokumentom v2 od njegove revizije 0 (SRV-33B-POTROSACI).
- `merkle` (neobavezno): `{ receiptId, index, treeSize, root, proof: [hex], leaves: [hex] | null }`; `leaves` su otisci potvrda tog dana redom zapisnika.
- `kljucevi.json`: popis pouzdanih ključeva (`EvidenceDomainKey`: ključ, domena, svrha, valjanost, opoziv). Dolazi izvan paketa, od ustanove.

Redom, i staje na prvom prekidu: `verifyEvidenceChainV2` (JCS, hash, prethodnik, glava) i nijedan prekid u brojevima događaja ni hashu dokumenta; `verifySignedEvidenceReceiptV2` za svaku potvrdu i usporedba njezinih polja sa segmentom (`segmentHash`, prethodnik, `previousReceiptId`, dokument, raspon, broj događaja, bajtovi, paket, domena); `findEvidenceStartBreakV2` i `replayEvidenceSegmentsV2` s poslužiteljskim replayerom koraka, koji provjerava `removedSha256` svakog uklonjenog raspona (B-12); `evidenceLogRoot` nad `leaves` i `verifyEvidenceLogInclusion` za `receiptId`. Druge implementacije provjere ovdje nema: koraci do replaya su `verifyEvidenceChainSource` iz `server/evidence/chain-verify`, ista funkcija koju noćna provjera radnika zove za svaki rad promijenjen u danu (SRV-DNEVNIK-NOCNA-PROVJERA, `server/evidence/nightly-check`); ovdje su samo čitanje datoteka i Merkle korak.

Izlaz je kod 0 i redak `ISPRAVNO: …` samo kad sve vrijedi, inače kod 1 i `NEISPRAVNO: <kod> (odsjecak n, dogadaj m, <razlog>)`. S `--json` ispis je jedan objekt `{ ok, problem, at: { segment, sequence, detail }, summary }` na stdout. Ulazni podaci se ne ispisuju, osim hashova i oznaka ključeva u sažetku.

Granice: `treeSize` i korijen dolaze iz paketa, a potpis dnevnog korijena provjerava `--root`; Merkle dokaz koji nije u paketu ispisuje se kao takav. Dokaz dosljednosti dvaju korijena, objava korijena i izvozni paket (DAN-341) nisu dio ovog koraka. Testovi: `chain.test.ts` (i kao stvarni proces).

## Paket evidencije s datotekom povjerenja (DAN-1563, main #789)

Druga, starija izvedba istog zadatka iz `main` (spojena u F4-SYNC): `package.ts` (provjera), `cli.ts` (naredba), testovi `package.test.ts`. Ne zamjenjuje `--chain` iznad; obje ostaju dok vlasnik ne odluči koju zadržati.

Provjera jednog paketa evidencije samo iz datoteka (DAN-1563): bez baze, bez mreže i bez poslužitelja. Sve provjere su pozivi postojećeg koda iz `server/domain/forensics`; ovdje se ništa ne sažima, ne kanonizira i ne provjerava potpis iznova.

```bash
pnpm evidence:package <paket.json> <povjerenje.json> [--json]
```

Izlaz `0`: nijedna provjera nije pala. Izlaz `1`: barem jedna je pala. Izlaz `2`: krivi argumenti ili datoteka koja se ne može pročitati kao JSON.

### Dvije datoteke

**Paket** predaje strana koja se provjerava:

```json
{
  "packageSchema": "ductura-evidence-verify-package-v1",
  "segments": ["<kanonski JCS tekst odsječka>", "..."],
  "receipts": [{ "payload": {}, "payloadDigestSha256": "...", "signature": {} }],
  "inclusions": [{ "index": 0, "proofHex": ["..."] }]
}
```

`segments` i `receipts` idu istim redom, jedna potpisana potvrda v2 po odsječku. `inclusions` je neobavezan; treba ga samo uz dnevni korijen.

**Povjerenje** donosi strana koja provjerava i nikad se ne čita iz paketa:

```json
{
  "evidenceDomainId": "<UUID v4>",
  "keys": [
    {
      "algorithm": "Ed25519",
      "keyId": "...",
      "keyVersion": "1",
      "encoding": "spki-der",
      "keyBase64Url": "...",
      "evidenceDomainId": "...",
      "purpose": "receipt",
      "validFrom": "...",
      "validTo": null,
      "revokedAt": null
    }
  ],
  "log": { "treeSize": 2, "rootHex": "..." }
}
```

`log` je neobavezan: objavljeni korijen dnevnika potvrda i njegova veličina.

### Što se provjerava

| Provjera   | Što znači `U REDU`                                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package`  | Obje datoteke imaju očekivani oblik.                                                                                                                      |
| `chain`    | Svaki odsječak je kanonski, veže se na sažetak prethodnog, prvi nema prethodnika, a zadnji je onaj na koji se obvezuje zadnja potvrda. Nema prekida niza. |
| `receipts` | Svaku potvrdu potpisao je važeći ključ očekivane domene i ona je potvrda upravo tih bajtova odsječka (sažetak, oznaka, prethodnik, raspon, veličina).     |
| `log`      | Svaka potvrda je u dnevniku čiji je korijen zadan u povjerenju. Bez `log` u povjerenju: `NIJE PROVJERENO`.                                                |
| `replay`   | Uvijek `NIJE PROVJERENO`, vidi granice.                                                                                                                   |

Provjere se ne zaustavljaju na prvoj koja padne; izvještaj uz svaku navodi razlog i redni broj odsječka. `NIJE PROVJERENO` ne dokazuje ništa i ne ruši ishod.

### Poznate granice

- **Koraci se ne izvode ponovno.** U ovom repou nema izvođača koraka uređivanja, a drugi napisan ovdje bio bi druga implementacija pravila editora. Alat zato ne potvrđuje da koraci iz odsječaka vode od početnog do završnog sažetka dokumenta.
- **Odrezan kraj.** Ako netko ukloni zadnje odsječke zajedno s njihovim potvrdama, ostatak je i dalje valjan lanac. To se vidi samo uz dnevni korijen i poznat broj potvrda, ne iz paketa samog.
- **Prekid niza je pad.** Zabilježeni prekid rednih brojeva ili sažetka dokumenta između odsječaka prijavljuje se kao `NIJE U REDU` s rednim brojem odsječka, i kad je nastao bez ičije namjere. Tumačenje ostaje čovjeku.
- **Veza `previousReceiptId` se ne provjerava.**
- Alat ne govori ništa o autoru ni o sadržaju rada; potvrđuje samo da zapis nije mijenjan nakon potpisa.
