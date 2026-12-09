# server/external/tsa

Područje iz [karte servera](../../../docs/server-map.md).

## Što radi

Port žiga vremena RFC 3161 za dnevnu kontrolnu točku (ISTR-2 koraci 1, 2 i 3, redak plana M3.9a; D-72, D-209). Plan je `docs/plan/ISTR-2-TSA.md` u `ductura/.github`; odluke O-1 do O-6 donesene su 27. 11. 2026.

- `buildTimeStampRequest` gradi `TimeStampReq` v1: otisak SHA-256 od točno 32 bajta, nov jednokratni broj (`newNonce`, 16 bajtova, 126 slučajnih bitova) za svaki pokušaj i `certReq = true`. TSA-u ide samo otisak; sadržaj, identifikator ni ime nikad ne dolaze do ovog modula.
- `verifyTimeStampResponse` provjerava `TimeStampResp` ovim redom: DER bez viška bajtova, za cijeli odgovor i za `TSTInfo` (`strictDer`; BER zapis istog sadržaja je `TSA_MALFORMED`). Provjerava se ovo iz X.690 §10 i §11: određene i minimalne duljine, minimalni INTEGER i ENUMERATED, BOOLEAN samo `00` ili `FF`, BIT STRING s najviše 7 neiskorištenih bitova koji su nula, prazan NULL, OBJECT IDENTIFIER s minimalnim podidentifikatorima, bez univerzalne oznake 0, oznake do 30 i konstruirani oblik od univerzalnih tipova samo za SEQUENCE i SET (OCTET STRING s `eContent` je primitivan). Od pravila DER-a ne provjerava se izostavljanje vrijednosti DEFAULT (§11.5), poredak SET OF (§11.6) ni sadržaj implicitno označenih primitivnih vrijednosti. Zatim se provjeravaju status (`granted` ili `grantedWithMods`), `SignedData` s jednim potpisnikom nad `TSTInfo` v1, algoritam i vrijednost otiska, jednokratni broj, `genTime` unutar prozora oko zahtjeva, certifikat potpisnika u odgovoru, ESSCertIDv2 (RFC 5035), valjanost certifikata u `genTime`, EKU (jedno kritično proširenje, samo `timeStamping`), potpis CMS-a (content-type, message-digest, potpis nad potpisanim atributima) i lanac do fiksiranog sidra u trenutku `genTime`. Lanac se gradi samo iz odgovora, `extraCertificates` i sidara, bez mreže. Dijelovi izvan potpisa moraju se slagati s potpisanima: `digestAlgorithms` sadrži algoritam potpisnika, a svaki certifikat na putu ima isti vanjski i unutarnji algoritam, BIT STRING potpisa bez neiskorištenih bitova i ECDSA potpis u strogom DER-u, s brojevima r i s u rasponu [1, n − 1] krivulje ključa izdavatelja (P-256, P-384, P-521; ključ druge krivulje odbija se; ZEL-SRV-TSA-SVOJSTVO). Isto vrijedi za potpis potpisnika. WebCrypto čita r i s po zadnjim bajtovima, pa bi veći broj prošao s drugim bajtovima.
- Svaki očekivani neuspjeh je rezultat s kodom (`TSA_ERROR_CODES`) i ključem `tsa.*` u `locales/hr.json`; funkcija ne baca ni za jedan ulaz (property test).
- `requestTimeStamp` šalje jedan pokušaj (`POST application/timestamp-query`, bez preusmjeravanja, istek po TSA-u, odgovor najviše 256 KiB). Odgovor 200 čija vrsta sadržaja nije `application/timestamp-reply` (bilo kojim velikim i malim slovima, s ispravnim parametrima ili bez njih; `isTimeStampReply`) odbija se kodom `TSA_CONTENT_TYPE` prije čitanja tijela. Zaglavlje dulje od `MAX_CONTENT_TYPE_LENGTH` (256 znakova) odbija se bez raščlanjivanja, a kraće se čita jednim prolazom slijeva nadesno, bez regularnog izraza koji bi se mogao vraćati (ReDoS bi zaustavio cijeli proces, a sinkroni kod ne prekida ni istek ni prekid zahtjeva). `stampWithTsa` radi do `maxAttempts` pokušaja s udvostručenim čekanjem, svaki s novim jednokratnim brojem (O-4 (a)). `stampWithAll` zove svaki TSA iz konfiguracije neovisno i istodobno, bez rezervnog (O-2 (c)); `anyVerified` kaže je li dan uspio (ADR §5 t. 5).
- Popis TSA-ova je konfiguracija (`parseTsaConfig`, format `ductura-tsa-v1`). `PILOT_TSA_CONFIG` su DigiCert i Sectigo (adresa RFC 3161 iz Sectigova CPS-a, §6.8); FINA kasnije ulazi kao treći unos bez promjene koda (O-1 (b)).
- `fetch` uvijek ubacuje pozivatelj: modul nikad ne dohvaća globalni `fetch` i ne uvozi mrežne module (`no-network.test.ts`). Testovi i CI zovu samo lažni TSA iz `@ductura/test-fakes/tsa`.

- `PINNED_TSA_ANCHORS` (`anchors.ts`, O-3 (a)): korijenski certifikati obaju TSA-ova fiksirani su u repou s otiskom SHA-256 DER-a i mijenjaju se samo PR-om. DigiCert Trusted Root G4 (`552f7bdc…0ac89988`; izvori: DigiCertovo preuzimanje certifikata i Mozillin skup korijena u Node.js-u i Debianovim `ca-certificates`) i Sectigo Public Time Stamping Root R46, samopotpisani (`4941b001…3ac046a5`; izvori: Sectigovo preuzimanje `.p7c` i zapis Certificate Transparency na crt.sh, id 4256644600). `anchors.test.ts` provjerava otisak, samopotpis i to da svaki TSA iz `PILOT_TSA_CONFIG` ima svoj korijen. `pinnedTrustMaterial()` daje materijal povjerenja po TSA-u.
- `collectRevocation` (`revocation.ts`, O-5 (b)): za svaki certifikat puta osim sidra dohvaća CRL s njegove točke distribucije (http/https, `GET` bez preusmjeravanja, najviše `MAX_CRL_BYTES`, najviše `MAX_CRL_URLS` adresa) i zadržava ga točno kako je primljen tek kad je DER, izdavatelj je onaj iz certifikata, potpisuje ga sljedeći certifikat puta, vanjski i unutarnji algoritam su isti, `thisUpdate` nije u budućnosti (uz razmak sata), `nextUpdate` nije prije `genTime` i CRL je potpun: nije delta CRL (RFC 5280 §5.2.4), `issuingDistributionPoint` nema `onlySomeReasons`, `indirectCRL` ni samo atributne certifikate, a nema ni kritičnog proširenja CRL-a ili unosa koje se ne čita. CRL koji navodi certifikat daje `TSA_REVOKED`; certifikat bez upotrebljivog CRL-a daje `problem` (`TSA_REVOCATION_INVALID` ili `TSA_REVOCATION_UNAVAILABLE`), a ne neuspjeh. OCSP se ne koristi: certifikati obaju TSA-ova imaju točku distribucije CRL-a.
- `createDailyTimeStamper` (`daily.ts`, korak 3): za jedan otisak zove svaki TSA neovisno (`stampWithTsa`), a CRL-ove provjerenog žiga skuplja čim je taj žig stigao, ne tek nakon pokušaja sporijeg TSA-a i vraća ishod po TSA-u u obliku porta `DailyTimeStamper` iz `server/evidence/daily-root` (odgovor točno kako je primljen, put certifikata, CRL-ovi, `revocationProblem`). Opozvan certifikat znači da žiga nema (`TSA_REVOKED`). Signal posla prekida svaki zahtjev i preskače čekanje između pokušaja. CRL izdavatelja čiji `keyUsage` nema `cRLSign` (RFC 5280 §6.3.3 (f)) i CRL čiji opseg (`onlyContainsCACerts` ili `onlyContainsUserCerts`) ne obuhvaća certifikat ne koriste se. Svaki unos za serijski broj znači opoziv, bez obzira na datum i razlog (namjerno konzervativno).

Tvrdnja ostaje ograničena (`BACKEND.md` §4.2, ADR §10 t. 1): žig pokazuje da su ti bajtovi postojali najkasnije u `genTime`, ništa o sadržaju, autorstvu ni potpunosti dnevnika.

Nije ovdje: pohrana žiga i praznine (`server/evidence/daily-root`, `timestamp.ts`), provjera spremljenog žiga u `evidence:verify` (korak 4) i stvarne snimke odgovora DigiCerta i Sectiga (zaseban operativni korak s vlasnikom).

Testovi: `daily.integration.test.ts` (stamper s lažnim TSA-om i lažnim poslužiteljem CRL-ova: oba TSA-a, opoziv, svaki način CRL-a, istek, preveliko tijelo), `anchors.test.ts`, `golden.integration.test.ts` (svaki način lažnog TSA-a daje točan kod), `client.integration.test.ts` (prijenos, pokušaji, dva TSA-a), `verify.property.test.ts` (promjena jednog bajta otiska, jednokratnog broja ili odgovora), `request.test.ts`, `config.test.ts`, `errors.test.ts`, `no-network.test.ts`. Vektor bez mreže provjerava `scripts/tsa-vektor`.

## Tko ga zove

Sastavljač radnika predaje `createDailyTimeStamper` poslu dnevne kontrolne točke (`server/evidence/daily-root`, port `DailyTimeStamper`) zajedno s popisom id-eva iste konfiguracije (`tsaIds: PILOT_TSA_CONFIG.tsas.map((t) => t.id)`), po kojem posao prepoznaje već žigosan dan; on jedini zove stvarne TSA-ove i CRL poslužitelje, u okolini s mrežom. Ulazna točka radnika koja registrira taj posao još ne postoji (VS-1b), pa ga zasad zovu samo testovi.

EVID-ZIG-PREDAJE: web proces (`server/http/submission.ts`, `submissionTimeStampingFor`) istim `createDailyTimeStamper` i `SUBMISSION_TSA_CONFIG` (isti TSA-ovi kao `PILOT_TSA_CONFIG`, ali 3 pokušaja s istekom 8 s i čekanjem 2 s pa 4 s, da pokušaji stanu u pola proračuna predaje od 60 s; `stampWorstCaseMs`) žigosa otisak potvrde svake predaje (`server/evidence/submission-timestamp.ts`). Stvarne TSA-ove zove samo kad okolina procesa ima vlastitu vrijednost `DUCTURA_SUBMISSION_TSA` točno `"1"`; inače svaka predaja dobiva zapis praznine s razlogom `TSA_DISABLED`. `fetch` ubacuje `server.ts`.

## Koje podatke dira

Ništa trajno. Otisak, jednokratni broj i odgovor postoje samo tijekom poziva; bajtove odgovora vraća pozivatelju točno kako su primljeni.

## Što izvozi

- `buildTimeStampRequest`, `newNonce`, `DIGEST_BYTES`, `NONCE_BYTES`, `RandomSource`;
- `verifyTimeStampResponse`, `parseAnchorsPem`, `parseCertificates`, `TimeStampExpectation`, `TrustMaterial`, `VerifiedTimeStamp`;
- `createDailyTimeStamper`, `pinnedTrustMaterial`, `DailyTimeStampOutcome`, `DailyTimeStamper`, `PINNED_TSA_ANCHORS`, `PinnedTsaAnchor`;
- `collectRevocation`, `crlUrlsOf`, `MAX_CRL_BYTES`, `MAX_CRL_URLS`, `RevocationDeps`, `RevocationMaterial`, `RevocationOptions`;
- `requestTimeStamp`, `stampWithTsa`, `stampWithAll`, `anyVerified`, `isTimeStampReply`, `MAX_CONTENT_TYPE_LENGTH`, `TsaClientDeps`, `TsaFetch`, `TsaStampOutcome`, `TIME_STAMP_QUERY`, `TIME_STAMP_REPLY`, `MAX_RESPONSE_BYTES`;
- `parseTsaConfig`, `PILOT_TSA_CONFIG`, `SUBMISSION_TSA_CONFIG`, `stampWorstCaseMs`, `TsaConfig`, `TsaEndpoint`, `TSA_CONFIG_FORMAT` i granice `TSA_MAX_*`;
- `TSA_ERROR_CODES`, `tsaError`, `tsaMessageKey`, `TsaError`, `TsaErrorCode`, `TsaResult`.

## Što ne smije uvoziti

Ništa iz drugih područja: ni `domain`, ni druge adaptere iz `external/`. Jedine vanjske ovisnosti su `pkijs` i `asn1js` na točnim verzijama. Popis je u [karti servera, §2](../../../docs/server-map.md#2-dopušteni-uvozi).
