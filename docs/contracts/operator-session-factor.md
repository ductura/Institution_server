# Drugi faktor operaterske sesije

## Izvor i granice

Korak 8 [karte servera](../server-map.md#3-tok-jednog-zahtjeva) traži postojeću AAI sesiju, račun na popisu operatera i drugi faktor potvrđen za tu sesiju (DAN-1092-1; D-262 Q06 i D-305). Vlasnik je 14. prosinca 2026. zatražio dovršetak operaterskih uloga sa stvarnim drugim faktorom.

Operater je i dalje postojeći račun s važećim retkom u `identity.platform_operator`. Uloga administratora aplikacije ili mrežnog inženjera sama ne upisuje taj redak. Migracija ne imenuje nijednog operatera i ne daje pristup sadržaju radova.

Ovaj korak uvodi trajni izvor potvrde i čitanje stanja. Sam ne priključuje operaterske putanje u `server.ts`; priključak mora koristiti stvarnu provjeru potpisa WebAuthna i izričito konfigurirane dopuštene mreže. Zadani `NO_OPERATORS` i `NO_SECOND_FACTOR` ostaju zatvoreni.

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
- Ti testovi namjerno zovu pouzdani poziv baze i nisu dokaz provjere kriptografskog potpisa. Taj dokaz pripada putanji HTTP → WebAuthn → autentikacijska uloga → ova funkcija.

Migracija se dodaje unaprijed; postojeće migracije ostaju nepromijenjene. Agent je primjenjuje samo u izoliranoj lokalnoj bazi. Staging i produkcija zadržavaju vlasnikov postupak objave.
