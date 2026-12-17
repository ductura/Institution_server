# Drugi faktor operaterske sesije

## Izvor i granice

Korak 8 [karte servera](../server-map.md#3-tok-jednog-zahtjeva) traži postojeću AAI sesiju, račun na popisu operatera i drugi faktor potvrđen za tu sesiju (DAN-1092-1; D-262 Q06 i D-305). Vlasnik je 14. prosinca 2026. zatražio dovršetak operaterskih uloga sa stvarnim drugim faktorom.

Operater je i dalje postojeći račun s važećim retkom u `identity.platform_operator`. Uloga administratora aplikacije ili mrežnog inženjera sama ne upisuje taj redak. Migracija ne imenuje nijednog operatera i ne daje pristup sadržaju radova.

`server/server.ts` priključuje čitanje članstva i potvrde kroz `createOperatorPolicyFor` kada je `OPERATOR_ALLOWED_NETWORKS` valjan i neprazan. Bez konfiguriranih mreža ostaju zatvoreni zadani `NO_OPERATORS` i `NO_SECOND_FACTOR`; nevaljana konfiguracija odbija pokretanje. Priključak ne dodaje operatere niti mijenja ovlasti drugih uloga.

## Potvrda u bazi

`identity.session_webauthn_confirmation` sadrži jedan redak po sesiji: identifikator sesije, ustanovu, identifikator registriranog ključa, vrijeme potvrde i vrijeme isteka. Ustanova je obvezna, bez zadane vrijednosti; uzima se iz zaključane sesije, a ključ mora pripadati istom računu i ustanovi. Čitanje ponovno provjerava ustanovu dokaza, sesije i ključa te račun ključa. Tablica ne sadrži token, hash tokena, potpis ni podatke AAI-ja. Ima prisilan RLS; čita je i piše samo `ductus_identity` kroz funkcije.

Poput `identity.session_device`, dokaz nema strani ključ prema kratkotrajnoj sesiji. Privatni `AFTER DELETE` trigger vlasnika uklanja dokaz kada se ukloni sesija, uključujući postojeći postupak zadržavanja `app.purge_ended_sessions`. Nema kaskadnog brisanja ni izmjene stupaca postojećih tablica. Dokaz nema ni strani ključ prema ključu WebAuthna: brisanje ili opoziv ključa odmah ga čini neupotrebljivim pri čitanju, a fizički redak uklanja se s njegovom sesijom. Postojeći katalog ključeva ostaje bez novih triggera i indeksa.

Potvrda vrijedi **15 minuta**, najdulje do apsolutnog isteka sesije. To je izričita izvedbena granica svježine, a ne rok izveden iz vremena izazova WebAuthna. Izazov zasebno vrijedi 120 sekundi. Potvrda ne prelazi na drugu istodobnu sesiju istog računa. `last_used_at` ključa nikad nije dokaz drugog faktora sesije.

`identity.confirm_webauthn_session(session_hash, credential_id, sign_count)` smije pozvati samo `ductus_auth`, nakon provjerenog potpisa tvrdnje. Prima SHA-256 tokena od 32 bajta, izvorni identifikator ključa od 1 do 1023 bajta i cijeli brojač od 0 do 2³²−1. Korisnik i ustanova dolaze iz sesije. Aplikacijska uloga nema pravo poziva ni izravnog pisanja potvrde. Postojeći `identity.use_webauthn_credential` ostaje poziv samo za brojač: ne potvrđuje sesiju.

Potvrđivanje zaključava najprije sesiju, zatim ključ. Ponovno provjerava stvarni sat nakon oba čekanja, živu sesiju i pripadnost ključa istom korisniku i ustanovi. Opozvan ključ odbija. Potrošnja brojača i zapis potvrde dio su iste transakcije. Brojač mora rasti, osim kada su i spremljeni i primljeni brojač nula, kao u postojećoj provjeri WebAuthna. Dva suparnička poziva s istim nenultim brojačem ne mogu oba uspjeti.

| Stanje                                                          | SQLSTATE |
| --------------------------------------------------------------- | -------- |
| Nepostojeća, odjavljena, apsolutno istekla ili neaktivna sesija | `ZD401`  |
| Nepostojeći, tuđi ili opozvan ključ                             | `ZD403`  |
| Brojač se nije povećao                                          | `ZD409`  |
| Nedostajući ili nevaljani argumenti                             | `ZD422`  |

Neaktivnost u bazi ostaje postojeća granica `app.current_actor`: dva sata. Poslužitelj zasebno primjenjuje konfigurirani kraći rok sesije, zadano 30 minuta. Ovaj korak ne mijenja trajanje obične prijave.

## Čitanje prava

`app.operator_session_state()` zove aplikacijska uloga kroz `withActor`. Ne prima korisnika ni ustanovu. Bez žive sesije baca `ZD401`; inače vraća točno jedno od stanja:

| Stanje        | Značenje                                                             |
| ------------- | -------------------------------------------------------------------- |
| `not_listed`  | Račun nema važeće članstvo operatera.                                |
| `unconfirmed` | Članstvo postoji, ali ova sesija nema svježu potvrdu važećeg ključa. |
| `confirmed`   | Živa sesija, članstvo i potvrda zadovoljavaju sve uvjete.            |

Svako čitanje ponovno provjerava sesiju, članstvo i opoziv ključa, bez predmemorije. Opoziv članstva ima prednost pred svježom potvrdom. Odjava i istek sesije onemogućuju korištenje postojećeg retka potvrde; nije potrebno čekati njegovo fizičko uklanjanje. Zahtjev koji je već prošao provjeru ne postaje retroaktivno neizveden; same poslovne funkcije i dalje provjeravaju sesiju i svoje ovlasti kada se pozovu.

## Dokaz

- `db/main/tests/381-operator-session-factor.sql`: prisilan RLS, prava svih uloga, granice argumenata, zabrana potvrđivanja kroz aplikacijski SQL, odvajanje sesija, brojač, rok, opoziv i odjava.
- `tests/db/operator-session-factor.integration.test.ts`: pravi PostgreSQL i promatrana čekanja na retke, suparničke potvrde, odjava, opoziv ključa, brisanje sesije s postojećim dokazom i istek tijekom čekanja.
- Ti testovi namjerno zovu pouzdani poziv baze i nisu dokaz provjere kriptografskog potpisa.
- `tests/db/operator-oidc-webauthn.integration.test.ts` spaja lokalni testni OIDC pružatelj sa stvarnom provjerom potpisa, pravi HTTP i PostgreSQL, stvarno potpisanu WebAuthn tvrdnju te istu tvornicu politike kao produkcijski poslužitelj. Pokriva privilegirani upis i njegov trag, odvajanje sesija, loš i ponovljen potpis, pogrešnu ulogu, istek potvrde, opoziv ključa i članstva, prestanak sesije između čitanja te pogrešnu ili nepostavljenu mrežnu konfiguraciju. Identiteti i ključevi su sintetički; test ne pristupa stvarnom AAI-ju ni fizičkom uređaju.

## HTTP i mrežni uvjeti

`createDatabases` zadržava popis i registraciju ključeva nad aplikacijskim `withActor`, a završetak tvrdnje priključuje na `confirmWebAuthnSession` nad zasebnim bazenom `auth`. Ruta poziva taj pisač tek nakon uspješnog `verifyAssertion`. Registracija ključa sama ne potvrđuje drugi faktor sesije. U bazu se šalje SHA-256 tokena, nikad token. Migracija i ispravan `AUTH_DATABASE_URL` potrebni su za svaki završetak tvrdnje WebAuthna, i kada su operaterske putanje zatvorene.

Oba čitanja operaterske politike koriste `app.operator_session_state()` u novoj transakciji, bez predmemorije. Ako je članstvo opozvano između čitanja, drugi poziv vraća `not_listed` i zahtjev završava s 403; odjavljena ili istekla sesija završava s 401. Kvar izvora završava s 503.

`OPERATOR_ALLOWED_NETWORKS` sadrži dopuštene klijentske adrese ili CIDR raspone, odvojene zarezom: najviše 16 unosa i 256 znakova, bez host bitova; najširi raspon je IPv4 `/8` odnosno IPv6 `/16`. Prazan popis generičkog IP sloja znači da taj sloj ne ograničava adresu, ali produkcijska tvornica bez izričitog nepraznog popisa ne priključuje izvore ovlasti i operaterski pristup ostaje zatvoren. Obične aplikacijske putanje ne ovise o tom popisu.

Izvor adrese ostaje postojeći korak 2 pipelinea: socket, pravilno konfigurirani povjerljivi proxyji ili valjana potpisana adresa web poslužitelja. Popis se ne kopira iz `TRUSTED_PROXIES`, zajedničkih raspona pružatelja ni proizvoljnog `X-Forwarded-For`. Stvarne klijentske mreže i pouzdan izvor njihove adrese moraju biti potvrđeni za okruženje; ova promjena ih ne postavlja.

## Uključivanje i upis ključa

Najprije se primjenjuje migracija i provjerava zasebna autentikacijska prijava. Prvi ključ odabranog računa registrira se i provjeri prije vlasnikova upisa članstva `identity.platform_operator`. Tek potom uključuje se potvrđeni popis klijentskih mreža. Nijedna migracija ni test ne upisuje stvarni račun ili stvarnu mrežu.

Postojeći RPC za registraciju dopušta prvi ključ kada nema aktivnog ključa, a odbija dodatni aktivni ključ i nakon potvrde drugog faktora. To sprječava da ukradena obična sesija računa s aktivnim ključem registrira svoj ključ. Oporavak drugim registriranim ključem iz D-262 Q06 još nema postupak upisa kroz ovaj API; ova promjena ne proširuje registraciju ni oporavak. Operatersko članstvo ne treba dodijeliti računu bez prethodno provjerenog ključa.

Migracija se dodaje unaprijed; postojeće migracije ostaju nepromijenjene. Agent je primjenjuje samo u izoliranoj lokalnoj bazi. Staging i produkcija zadržavaju vlasnikov postupak objave.
