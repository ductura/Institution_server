# ADR: ugovor izlaza iz usluge (paket i manifest)

SRV-1810 `izlaz-iz-usluge-ugovor`, plan M10.6-P01 (F-04), D-274 MQ12, Ductus DAN-416.

**Status: ODOBREN** (Daniel 12. 12. 2026., Ductus#2071 c.7641121757: „Odobravam sve.”; ugovor i oblik manifesta `ductura-institution-exit-v1`). P02 i P03 rade se prije pilota. P02 (stanje izlaza, jedini operaterov čitač i posao izvoza) izgrađen je u PRAVO-IZVOZ-USTANOVA, niže „P02”. Predaja paketa (P03) je zaseban korak.

Kod je u [`server/contracts/institution-exit/`](../../server/contracts/institution-exit/): TypeBox sheme, tipovi i `checkInstitutionExitManifestV1`, s testovima.

## Kontekst

- **D-274 MQ12:** izlaz pokreće operater (konzola, D-262 Q06) na pisani zahtjev ustanove, paket se predaje imenovanom primatelju s manifestom, a izlaz ne pokreće brisanje.
- Slika A-08 (`m10-admin-reference`): na stranici ustanove nema gumba koji pokreće izlaz. Potvrda je zapis o predaji paketa (primatelj, otisak manifesta, „Podaci u Ducturi nisu obrisani.”).
- Izlazna odredba ugovora o obradi (D-264 Q13) je otvorena (radnja vlasnika).

## Odluka

1. **Tko pokreće.** Samo operater Ducture, na pisani zahtjev ustanove. U manifestu je `startedBy` doslovno `"operator"`. Administrator ustanove, nastavnik, student i referada ne pokreću izlaz i ne dobivaju rutu za to. Zahtjev (`InstitutionExitRequestV1`) nosi `institutionId`, referencu pisanog zahtjeva (broj iz urudžbenog zapisnika, najviše 120 znakova, bez teksta dopisa) i oznaku primatelja; bez adrese, računa i osobnih podataka.
2. **Što se ne briše.** Izlaz samo čita. `deletesNothing` je doslovno `true` u manifestu, a `deletion` doslovno `"none"` u zapisu predaje. Izlaz ne mijenja rokove čuvanja, ne skida pravno zadržavanje i ne dira hash-eve i potvrde (klasa 27). Zatvoren popis `INSTITUTION_EXIT_NEVER_V1` to imenuje, a test ga pribija.
3. **Oblik paketa.** `manifest.json` i `data/<ime>.jsonl` (ili `.bin` za privitke). Manifest `ductura-institution-exit-v1`: `exitId`, `institutionId`, referenca zahtjeva, primatelj, `generatedAt`, `deletesNothing` i popis datoteka (`path`, `dataClass` 1 do 30, `rowCount`, `byteLength`, `sha256`). Datoteke su poredane po putanji (redoslijed kodnih jedinica) i bez duplikata; svih 30 klasa podataka ima barem jednu datoteku (prazna klasa je datoteka s `rowCount` 0, da primatelj razlikuje „nema” od „izostavljeno”). Hash manifesta čuva se uz manifest, nikad u njemu.
4. **Zapis predaje.** `InstitutionExitHandoverV1`: `exitId`, `manifestSha256`, primatelj, vrijeme predaje i `deletion: "none"`. To je jedino što se zapisuje pri predaji.
5. **Stanja.** `requested`, `running`, `ready`, `handed_over`, `failed`; nema stanja brisanja.
6. **Nema rute za korisnike.** Jedine rute su tri operaterske rute iz P02 pod `/api/v1/ops`; test (`check.test.ts`) to provjerava.

## Pretpostavke

- Popis klasa je 30 klasa iz Ductus `docs/privacy/06-klase-podataka.md` §2; ugovor ih identificira brojem i ne uvozi katalog iz drugog područja.
- „Manifest DAN-341” iz odluke MQ12 nije bio dostupan oblaku, pa je oblik manifesta najmanji razuman, po uzoru na manifest uvoza ([import-contract.md](import-contract.md)). Ako DAN-341 traži drugačija polja, mijenja se ovaj ugovor prije P02.
- Ograničenja (najviše 200 datoteka, duljine oznaka) su prijedlog; granica veličine paketa i način predaje (kanal, šifriranje) odlučuju se u P02 i P03.

## P02 (PRAVO-IZVOZ-USTANOVA)

Odluka vlasnika 12. 12. 2026.: nova tablica stanja izlaza i jedan uski SECURITY DEFINER čitač po ustanovi, samo za operatera iza koraka 8 (drugi faktor), ništa šire.

- **Stanje:** `identity.institution_exit` (migracija `20261223030000_institution_exit.sql`): zahtjev, `requested` → `running` → `ready` (s SHA-256 manifesta) ili `failed` (zatvoren kod). Upisano se ne mijenja i ništa se ne briše; `handed_over` ostaje za P03. Jedan otvoren izlaz po ustanovi.
- **Čitač:** `app.operator_institution_exit_rows` daje stranicu redaka jednog izvora ustanove izlaza koji radi, po ključu tablice. Ne daje nijedno novo pravo nad tablicama: čita kao vlasnik izvora (`ductus_identity`, ili `ductus_evidence` kroz privatni most). Izvori su zatvoren popis `app.institution_exit_sources()` s klasom (1 do 30) i stupcima koji nikad ne izlaze (hashevi tokena sesija, poveznica i kodova, token pisanja prikaza uživo). pgTAP `345-institution-exit.sql` traži da svaka tablica sa stupcem `institution_id` bude izvor ili izuzeta s razlogom.
- **Paket:** jedna datoteka po klasi, `data/class-NN.jsonl`, uvijek svih 30 (unutar granice od 200 datoteka); redak je `{"source":"shema.tablica","row":{…}}`. Manifest se provjerava s `checkInstitutionExitManifestV1` prije zapisa, a hash se čuva u `manifest.json.sha256` uz manifest i u bazi.
- **Rute:** `server/http/institution-exit` (popis, zahtjev, pokretanje).

## Otvoreno

- Izlazna odredba ugovora o obradi (D-264 Q13), radnja vlasnika.
- P03: predaja paketa (kanal, šifriranje, zapis `InstitutionExitHandoverV1`).
- Privici i sadržaj u pohrani objekata (S3, `.bin` datoteke ugovora) nisu u paketu P02; paket nosi retke baze, a time i pokazivače na objekte.
- Izuzete tablice (popis s razlozima u pgTAP 345): među njima `identity.profile_photo` (vlasnik je čita samo za vlastitu sesiju) i prijave problema (klasa 31, izvan 30 klasa ugovora v1). Ulaze tek odlukom.
- Klase pojedinih tablica dodijeljene su po imenu i namjeni tablice nad Ductus `docs/privacy/06-klase-podataka.md` §3; tablice kojih ondje nema treba potvrditi u M10.1.
