# server/downloads/portable-record

Prenosivi zapis predaje u području [preuzimanja](../README.md) (SRV-1312; plan M7.10; D-49, A-07, D-173, D-263 Q24).

## Što radi

`buildPortableRecord` gradi deterministički ZIP jedne predaje: isti podaci daju iste bajtove (zapisi bez sažimanja, fiksno vrijeme, fiksan redoslijed). U korijenu ZIP-a su:

| Datoteka                     | Sadržaj                                                                                                                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`              | JCS `{ format, submissionId, dailyRoot, files }`: svaka druga datoteka s veličinom i SHA-256 (manifest s otiscima, D-173)                                         |
| `potvrda.json`               | JCS potpisane potvrde predaje V2, kakvu je student dobio                                                                                                          |
| `kljuc-potvrde.json`         | JCS javnog ključa potvrde s valjanošću (`EvidenceDomainKey`)                                                                                                      |
| `rad.json`                   | točni bajtovi predanog teksta; njihov SHA-256 je `artifactSha256` potvrde                                                                                         |
| `potvrda-predaje.pdf`        | PDF potvrde (`renderReceiptPdf`), isti kao `student.receipt-pdf.get`: uz vezani kod potvrde QR nosi `/provjera#k={kod}` i kod je ispisan ispod njega (Dizajn 1.1) |
| `dnevni-korijen.json`        | spremljeni potpisani dnevni korijen dana potvrde (SRV-1311), samo kad postoji                                                                                     |
| `kljuc-dnevnog-korijena.pem` | javni Ed25519 ključ dnevnog korijena (SPKI PEM), uz korijen                                                                                                       |
| `merkle-dokaz.json`          | JCS `{ entry, index, treeSize, proof }`: unos potvrde u stablu tog dana, uz korijen                                                                               |

Prije pisanja sve se provjerava istim funkcijama kao pri provjeri: potvrda mora biti svoj JCS, imati spremljeni digest i potpis ključem koji baza navodi; tekst mora dati `artifactSha256`; unosi dana moraju dati korijen i sadržavati unos potvrde. Inače je odgovor zatvoreni kod (`PortableRecordRefusal`) bez ikakve vrijednosti zapisa.

Unos predaje u dnevniku evidencije je `{ receiptId: submissionId, acceptedAt: signedAt do milisekunde, digest: payloadDigestSha256 }` (`submissionLogEntry`), u obliku unosa SRV-1311.

`verifyPortableRecord` provjerava raspakirani zapis bez mreže i baze: manifest i otisci, potpis potvrde, otisak teksta (promjena jednog bajta teksta ruši provjeru), a uz dnevni korijen njegov potpis (`DailyRootCheck`, format SRV-1311, predaje ga CLI) i Merkle dokaz za vlastiti unos potvrde. Pokreće je `scripts/evidence-verify --record <mapa>`.

Dnevni korijen daje izvor `PortableDailyRootSource`. [Ruta preuzimanja](../../http/portable-record/index.ts) trenutačno koristi `PENDING_DAILY_ROOT`, pa manifest kaže `pending`. Graditelj podržava i `included` kada dobije dnevni dokaz.

### Potpisan popis datoteka, format v2 (R-25)

U formatu v1 manifest nije potpisan, pa se PDF može promijeniti zajedno sa svojim retkom. S ulazom `signList` graditelj piše `ductura.portable-record.v2`: iste datoteke i `potpis-popisa.json`, JCS `{ schema, key, signature }`. Potpis je Ed25519 nad `ductura.portable-record-list.v1`, LF i sirovim SHA-256 bajtova `manifest.json` (`listSigningInput`). Manifest tu datoteku ne navodi jer ne može nositi otisak vlastitog potpisa.

Graditelj provjerava potpis prije pisanja; bez valjanog potpisa nema ZIP-a. `verifyPortableRecord` prihvaća popis samo ako ga je potpisao ključ potvrde ili ključ iz `publishedKeys`, inače vraća `list_key_unconfirmed`. Za v1 vraća `listKeyId: null`. Granica: cijeli zapis prepisan u v1 bez potpisa popisa i dalje prolazi kao v1, zato se taj podatak ispisuje.

## Devet pitanja za fakultet

Za jednu predaju zabilježite oznaku predaje, datum provjere, verziju alata i [izlaz naredbe `--record`](../../../scripts/evidence-verify/README.md#kako-fakultet-čita-rezultat). Nalaz čuvajte izvan raspakirane mape. Za svako pitanje iz okvira ALCOA+ navedite što ste provjerili, uočeno odstupanje ili „nije provjereno”. Kod 0 sam po sebi ne daje devet potvrdnih odgovora. Izvoz evidencije (`evidencija-rada.zip`) istih devet odgovora o svojem zapisu nosi u datoteci `procitaj-me.txt`, uz izbrojene praznine (R-35, `server/evidence/evidence-export/build.ts`).

| Svojstvo     | Što provjeriti na kopiji                                                                                          | Granica nalaza                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Pripisivost  | U potpisanoj potvrdi usporedite `principalId` s očekivanom oznakom računa iz ovlaštenog izvora.                   | Oznaka računa ne utvrđuje tko je pisao tekst.                                                 |
| Čitljivost   | Otvorite PDF potvrde i usporedite oznaku predaje s `potvrda.json`.                                                | Alat provjerava bajtove PDF-a prema manifestu. Čitljivost i sadržaj prikaza provjerava osoba. |
| Pravodobnost | Usporedite vrijeme zahtjeva `requestedAt`, rok `dueAt` i vrijeme potpisa `signedAt`.                              | Iz njih se ne vidi kada je nastala svaka izmjena rada.                                        |
| Izvornost    | Alat uspoređuje otisak bajtova `rad.json` s `artifactSha256` u potpisanoj potvrdi.                                | Podudaranje vrijedi za predani tekst. Ne utvrđuje njegovo podrijetlo prije predaje.           |
| Točnost      | Usporedite `assignmentId`, `assignmentVersion` i `revision` s neovisnim zapisom očekivane predaje.                | Valjan potpis može pripadati drugoj predaji.                                                  |
| Potpunost    | Alat provjerava popis i obvezne datoteke prema `dailyRoot`. Zasebno pročitajte `evidenceRecord` u potvrdi.        | Paket može biti cjelovit i kada `with_gaps` označava praznine u evidenciji rada.              |
| Dosljednost  | Alat uspoređuje `submissionId` u manifestu i potvrdi. Uz dnevni dokaz provjerava i uključivanje unosa te potvrde. | Bez priloženog dokaza uključivanje ostaje neprovjereno.                                       |
| Trajnost     | Sačuvajte izvorni ZIP prema pravilima ustanove. Ponovite provjeru na kopiji obnovljenoj iz arhive.                | Jedna uspješna provjera ne potvrđuje buduću obnovljivost.                                     |
| Dostupnost   | Provjerite može li ovlašteni primatelj raspakirati kopiju i pokrenuti alat bez mreže i baze.                      | Provjera vrijedi za tu kopiju i taj trenutak. Ne ispituje buduću dostupnost preuzimanja.      |

## Tko ga zove

Rute `student.portable-record.get` (v1) i `student.portable-record-second.get` (v2) (`server/http/portable-record`) i CLI `scripts/evidence-verify`.

## Koje podatke dira

Samo ulaz funkcija. Ne otvara bazu, pohranu ni mrežu.

## Što izvozi

`buildPortableRecord`, `verifyPortableRecord`, `submissionLogEntry`, `logEntryDay`, `PENDING_DAILY_ROOT`, konstante imena i granica (`PORTABLE_RECORD_FILES`, `PORTABLE_RECORD_FILENAME`, `PORTABLE_RECORD_FORMAT`, `SIGNED_PORTABLE_RECORD_FORMAT`, `DAILY_ROOT_FILES`, `MAX_PORTABLE_RECORD_FILE_BYTES`) i tipove (`index.ts`).

## Što ne smije uvoziti

Vrijede rubovi iz [karte servera](../../../docs/server-map.md): `domain` kroz `index.ts`; ne uvozi `evidence`, pa potpis dnevnog korijena provjerava pozivatelj.
