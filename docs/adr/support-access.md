# ADR: zabilježeni pristup podrške sadržaju rada

NF-O-PODRSKA-ADR `nf-o-podrska-adr` (orkestrator 6. 12. 2026.), Ductus Q-5, D-199 t. 3, D-288, D-172, D-305.

**Status: PRIJEDLOG.** D-288 kaže da ADR piše pisac, a potvrđuje ga vlasnik. Dok ga vlasnik ne potvrdi, ništa od postupka se ne gradi (D-199 t. 3, D-262 Q31, D-305) i vrijedi D-172 bez iznimke: operater ne čita sadržaj rada ni na jednom putu. Ovo je samo dokument: nema tablice, RPC-a, rute, teksta sučelja ni posla.

Ovaj ADR nastavlja Ductus ADR od 6. 11. 2026. (`docs/adr/2026-11-06-zabiljezeni-pristup-podrske.md`), koji je za svako pitanje dao samo opcije. Odluka D-288 (9. 11. 2026.) nakon njega je zatvorila glavna pitanja (čiji pristanak, gdje se potvrđuje, najdulji istek, obavijest, zapis). Ovaj dokument iz odlučenog teksta izvodi jedan postupak za Institution_server. Gdje izvori šute, izbor je zapisan pod „Pretpostavke” i čeka vlasnikovu potvrdu.

## 1. Kontekst: što je već odlučeno

- **D-199 t. 3** (ODLUČENO 1. 11. 2026.): podrška operatera smije čitati sadržaj rada samo u zabilježenom postupku iznimnog pristupa: pristanak fakulteta za konkretan slučaj, razlog, najuži opseg, istek i revizijski trag u `audit`, kako opisuje ugovor o obradi. Dopunjuje D-172 samo za taj postupak. D-199 t. 5: pravila 1 do 17 iz Ductus `docs/PRODUCT.md` §5 se ne mijenjaju.
- **D-288** (ODLUČENO 9. 11. 2026., Q-5): pristup podrške sadržaju samo uz **studentov** pristanak za jedan slučaj, potvrđen u aplikaciji, najdulje 72 h, uz obavijest studentu i zapis pristupa koji student vidi.
- **D-305** (ODLUČENO 14. 11. 2026.): za pristup podrške vrijede uvjeti D-199 t. 3 **i** D-288; njihov međusobni odnos D-305 ne mijenja. Operateri se prijavljuju i s FIDO2. Pravilo C-23 vrijedi i za operatere.
- **D-172 i D-262 Q06**: zasebna prijava operatera s drugim faktorom (sigurnosni ključ), zasebna vrsta sesije; do osnivanja pravne osobe operaterski pristup ima samo vlasnikov račun. **D-264 Q13**: ugovor o obradi potpisuje se prije tehničke probe.
- **D-29** (čeka pisanu potvrdu FPZG-a): FPZG je voditelj obrade, Ductura izvršitelj; privola nije osnova obrade. **D-257**: pristup podrške ulazi u DPIA koju vodi FPZG s DPO-om.
- **Ductus `docs/PRODUCT.md` §3**: administrator ustanove ne čita sadržaj radova; administrator aplikacije i operater čitaju ga samo u ovom postupku pod uvjetima D-288; mrežni inženjer nikad. §4: pojedinosti zaključuje ADR prije izgradnje.
- **§5 pravilo 17**: student vidi tko je i kada otvorio njegov rad. **Pravilo 7**: reprodukciju i usporedbu verzija ima samo mentor, odnosno nastavnik zadatka, i student za svoj rad; „od ostalih uloga nitko drugi”. Međustanja su samo u prikazu uživo i reprodukciji.

## 2. Stanje koda (`main` @ `7c0ca7b`)

- `audit.access_log` (`db/main/migrations/20261021120000_audit_access_log.sql`, uloge iz `20261111180000_access_log_reader_roles.sql`) bilježi otvaranja rada: ustanova, dokument, zadatak, vlasnik, čitatelj, `reader_role` (`teacher`, `mentor`, `seminar_teacher`), površina i vrijeme. Čitatelj je strani ključ na `identity.user_account` iste ustanove, pa operater (koji nije korisnik ustanove) danas ne može biti upisan, a nema ni stupca za razlog.
- Studentov dnevnik pristupa je ruta `work.access.get` ([`server/contracts/routes/access-log.ts`](../../server/contracts/routes/access-log.ts)); uloge su zatvoren popis `WORK_ACCESS_ROLES` s `unknown` za nepoznatu.
- Prijava problema postoji (`identity.problem_report`, [`server/support`](../../server/support/README.md), usmjeravanje u `20261215100000_problem_report_routing.sql`), ali **nije sidro** za ovaj postupak: ne imenuje rad (samo kategoriju, put stranice i, za prijavu o kolegiju, kolegij), ide mrežnom inženjeru, nastavnicima kolegija ili administratoru ustanove, a ne operateru, čitatelj nikad ne saznaje tko ju je poslao, a stanje `resolved` se može vratiti u `received`.
- Operaterske rute postoje kao zasebna skupina (`ops.*`) iza koraka 8 (sesija operatera); FIDO2 modul postoji (`server/http/webauthn.ts`). Ruta, tablica ili RPC za pristup podrške sadržaju ne postoji, i to je ispravno stanje do potvrde ovog ADR-a.

## 3. Odluka

### 3.1 Dva pristanka, oba obvezna

Pristup nastaje samo kad postoje **oba** pristanka za isti zahtjev: pristanak fakulteta (D-199 t. 3) i pristanak studenta (D-288). Jedan bez drugoga ne otvara ništa. Nema hitnog puta bez studenta ni puta samo uz fakultet: ako student nije dostupan ili odbije, podrška ne čita sadržaj, nego kvar rješava bez njega.

Zašto oba: D-305 kaže da vrijede uvjeti obiju odluka i ne mijenja njihov odnos. Ispunjavanje obaju je jedino tumačenje koje ne krši nijednu.

### 3.2 Tko što smije

| Radnja              | Tko                                                                                                                                                            | Kako                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Pokrenuti zahtjev   | Samo operater Ducture u operaterskoj sesiji, prijavljen sigurnosnim ključem (D-172, D-262 Q06, D-305). Do pravne osobe to je samo vlasnikov račun (D-262 Q06). | Operaterska konzola, skupina `ops.*` |
| Pristanak studenta  | Samo student vlasnik tog rada, prijavljen kroz AAI@EduHr (D-09)                                                                                                | U aplikaciji, za jedan zahtjev       |
| Pristanak fakulteta | Administrator ustanove kojoj rad pripada, prijavljen kroz AAI@EduHr (D-16), i koji nije isti račun kao operater                                                | U aplikaciji, za jedan zahtjev       |
| Čitati sadržaj      | Samo operater koji je pokrenuo zahtjev, u operaterskoj sesiji, dok pristup vrijedi                                                                             | Konzola, samo u opsegu iz §3.4       |
| Opozvati            | Student, administrator ustanove ili operater, u bilo kojem trenutku prije isteka                                                                               | Odmah, bez obrazloženja              |

Ne smiju: nastavnik, mentor i asistent (već imaju pristup iz odnosa i nisu strana u kvaru), mrežni inženjer (§3 PRODUCT-a: nikad sadržaj), administrator aplikacije osim ako je operater u smislu D-172 (D-305 to ostavlja otvorenim, §7 O-3), drugi administrator druge ustanove (C-23). Administrator ustanove **odobrava bez čitanja**: vidi razlog, opseg i istek, nikad sadržaj (PRODUCT §3). Ovaj ADR ne uvodi postupak u kojem administrator ustanove čita sadržaj (Ductus ADR 6. 11., O6/nesklad A: ne).

### 3.3 Konkretan slučaj i razlog

- Konkretan slučaj je **jedan slučaj podrške**: novi zapis u `audit` koji stvara operater u konzoli i koji imenuje točno jedan rad (§3.4). Slučaj nije prijava problema (§2): ADR ne veže zahtjev na `identity.problem_report`, ne daje operateru uvid u prijave i ne mijenja pravilo da čitatelj prijave ne zna podnositelja. Slučaj ima vlastito stanje (otvoren, zatvoren); zatvoren slučaj se ne otvara ponovno. Jedan slučaj ima najviše jedan zahtjev; novi zahtjev za isti rad znači novi slučaj.
- Kako operater sazna za kvar (npr. student ili ustanova mu se javi izvan aplikacije; prijava problema danas operatera ne dosiže) nije dio postupka. Smije li se slučaj povezati s prijavom problema, i kako uz pravilo o skrivenom podnositelju, otvoreno je pitanje §7 O-6; ako vlasnik to želi, izvedba mora dodati vezu prijave s radom, operaterski uvid u prijavu i pristanak podnositelja na otkrivanje veze.
- Razlog je obvezan i ima dva dijela: **kategorija iz zatvorenog popisa** tehničkih kvarova (npr. spremanje ili sinkronizacija, prikaz, uvoz, izvoz, predaja) i **kratak tehnički opis** (najviše 500 znakova) što podrška treba vidjeti i zašto se kvar ne može riješiti bez sadržaja.
- Popis kategorija namjerno nema nijednu kategoriju o autorstvu, korištenju AI-ja, akademskom integritetu ili ponašanju studenta. Pristup podrške ne služi provjeri rada, ocjeni ni postupku protiv studenta (§5 pr. 1 do 3, 13).
- Razlog ne smije sadržavati citat iz rada ni osobne podatke; to je pravilo za operatera i provjera u DPIA-i, ne strojna provjera.

### 3.4 Najuži opseg

Zahtjev imenuje točno:

1. **jedan rad** (`documentId`) studenta koji daje pristanak;
2. **jedan ili oba prikaza** iz zatvorenog popisa:
   - `saved_text`: zadnje spremljeno stanje dokumenta na poslužitelju, samo za čitanje, jedna snimka u trenutku otvaranja;
   - `submitted_text`: jedna imenovana predana ili poslana verzija.

Izvan opsega su uvijek, i ne mogu se zatražiti: prikaz uživo, reprodukcija, usporedba verzija i međustanja (pravilo 7: nitko osim mentora, odnosno nastavnika zadatka, i studenta), sažetak procesa i evidencija pisanja, klasa promjena znak po znak i sve iz vremena pisanja (§5 pr. 4), razgovori s AI pomoćnikom, izjava, komentari i prijedlozi nastavnika, mentorovi radni zapisi (D-130), ocjena, razlog produljenja roka (Ductus ADR 6. 11., 8c: izvan opsega), drugi radovi istog studenta i radovi drugih studenata.

Pristup je samo čitanje u konzoli: bez preuzimanja, izvoza, kopiranja u drugi sustav, uređivanja, komentara i slanja sadržaja AI-ju ili trećoj strani. Iz pročitanog sadržaja ništa se ne izračunava i ne pohranjuje izvan zapisa iz §3.6.

### 3.5 Istek i opoziv

- Operater u zahtjevu traži trajanje od najviše **72 h** (D-288). Pristup počinje kad je dan drugi od dvaju pristanaka, a istječe točno nakon traženog trajanja; produljenja nema, novi pristup traži novi zahtjev i oba nova pristanka.
- Zahtjev za koji oba pristanka ne stignu u 72 h od pokretanja propada i ne može se više potvrditi.
- Svako otvaranje provjerava valjanost pristupa (oba pristanka, nije istekao, nije opozvan, isti operater, rad i prikaz u opsegu) u istoj transakciji u kojoj čita sadržaj. Istek ili opoziv između dva čitanja znači da drugo čitanje ne prolazi.
- Opoziv studenta ili administratora ustanove djeluje odmah i ne treba obrazloženje. Odbijanje ili opoziv ne utječe na rad, rok ni ocjenu studenta; to piše u obavijesti.
- Zatvaranje slučaja (operater) zatvara i pristup.

### 3.6 Revizijski trag

Trag je u shemi `audit`, append-only, s prisilnim RLS-om i retcima u pgTAP matrici (tvrda pravila). Bilježi se svaki događaj zahtjeva: pokrenut, pristanak ili odbijanje studenta, pristanak ili odbijanje fakulteta, aktiviran, otvaranje (prikaz, vrijeme), opozvan (tko), istekao, zatvoren. Svaki događaj ima zahtjev, ustanovu, rad, tko ga je napravio (uloga i račun) i vrijeme. Razlog i opseg zapisuju se jednom, u zahtjevu, ne u `access_log` (Ductus ADR 6. 11., O7/nesklad B).

Tko vidi:

- **Student** u svom dnevniku pristupa (pravilo 17) vidi svako otvaranje svog rada od strane podrške: vrijeme, prikaz i čitatelja kao ulogu „podrška Ducture” s postojanom oznakom operatera (ne ime osobe, §7 O-4). Uz to vidi svoj zahtjev: razlog, opseg, istek, oba pristanka i opoziv.
- **Administrator ustanove** vidi cijeli trag zahtjeva svoje ustanove, uključujući otvaranja, bez sadržaja (PRODUCT §3: revizijski trag pristupa svoje ustanove).
- **Operater** vidi trag svojih zahtjeva. Nastavnik i mentor ga ne vide; to nije prikaz rada (pravilo 5 se ne mijenja jer se nastavniku ništa ne dodaje).

Trag ne sadrži sadržaj rada, mjere ni zaključke o radu ili studentu (§5 pr. 1 do 3). Trajanje čitanja, broj znakova pročitanih i slične mjere se ne bilježe i ne prikazuju; otvaranje je redak s vremenom, kao u postojećem dnevniku pristupa (D-274 MQ10).

### 3.7 Obavijest studentu

Obavijest je u aplikaciji (e-pošta P-17 je odgođena do nakon pilota):

1. kad je zahtjev pokrenut: što je zatraženo (razlog, rad, prikaz, trajanje), da odluka ne utječe na rad, rok ni ocjenu, i da pristanak može opozvati;
2. kad pristup postane aktivan;
3. kad pristup završi (istek, opoziv ili zatvaranje), s brojem otvaranja i poveznicom na dnevnik pristupa.

Obavijest o privatnosti prije početka rada mora najaviti ovaj postupak (što se s radom može dogoditi i uz čije pristanke); radi li to postojeći tekst već, provjerava izvedba; točan tekst je posao sučelja i skenera zabranjenih izraza, ne ovog ADR-a.

### 3.8 Preduvjeti prije stvarnih studenata

Sa stvarnim studentima postupak se ne koristi dok ne postoje: potpisan ugovor o obradi koji ga opisuje (D-199 t. 3, D-264 Q13), DPIA (D-257) i pisana potvrda FPZG-a da je administrator ustanove osoba koja daje pristanak fakulteta (§7 O-1). Dotad je izgradnja dopuštena (nakon potvrde ADR-a), a rad samo s izmišljenim podacima.

## 4. Što izvedba mora dokazati

Svaka točka je zahtjev za testom (pgTAP ili integracijski), ne prijedlog koda. Plan napada je zaseban issue (§8).

1. Bez oba pristanka za isti zahtjev nijedno čitanje sadržaja ne prolazi; zasebno: samo student, samo fakultet, nijedan.
2. Pristanak drugog studenta, administratora druge ustanove, nastavnika, mrežnog inženjera ili samog operatera ne vrijedi.
3. Čitanje izvan opsega (drugi rad, drugi prikaz, prikaz s popisa isključenih) se odbija; tuđe i nepostojeće daje isti odgovor.
4. Istek i opoziv vrijede i između dvaju čitanja; trajanje preko 72 h, zahtjev bez slučaja ili razloga i drugi zahtjev za isti slučaj se odbijaju; čitanje u zatvorenom slučaju se odbija.
5. Svaki operaterski put osim ovog postupka i dalje ne čita sadržaj (D-172).
6. Svako otvaranje ostavlja append-only zapis koji student vidi u dnevniku pristupa, a administrator ustanove u tragu; zapis se ne može izmijeniti ni obrisati iz aplikacijskih uloga.
7. Odgovori i zapisi ne sadrže postotke, ocjene, sumnju, rangiranje ni mjere iz vremena pisanja (§5 pr. 1 do 4).
8. Sesija koja nije operaterska (FIDO2) ne može pokrenuti zahtjev ni čitati.

## 5. Posljedice za izvedbu

- Studentov dnevnik danas je ruta `work.access.get` sa zatvorenim popisom uloga. Proširenje popisa uloga tom rutom `contracts:breaking` odbija (prethodnik: Ductus #730, `peer_reviewer`). Zato ovaj ADR predlaže **aditivnu novu rutu** za studentov pregled pristupa podrške, koju sučelje prikazuje uz dnevnik pristupa na istoj stranici. Promjena postojećeg ugovora traži vlasnikovu odluku.
- Novi zapisi trebaju nove tablice u `audit` (slučaj, zahtjev i događaji) i nove SECURITY DEFINER funkcije; to je nova promjena prava, pa izgradnja ide kao kritični zadatak sa spajanjem samo uz ODOBRENO i ci-ok.
- Redoslijed izgradnje (nakon potvrde, svaki korak zaseban PR): ugovor i migracija s pgTAP matricom; operaterska konzola (zahtjev, čitanje); pristanak studenta i obavijest; pristanak i trag za administratora ustanove; WEB zasloni.

## 6. Pretpostavke

Izvori ih ne određuju; izabrao ih je pisac po nalogu („ne pitaj, odluči i zapiši”). Svaka se mijenja vlasnikovom potvrdom ovog ADR-a.

- Pristanak fakulteta daje administrator ustanove (Ductus ADR 6. 11., §4 opcija A). Jedina je od tamošnjih opcija koja već postoji u aplikaciji i prijavljuje se kroz AAI@EduHr; jedna osoba je dovoljna jer drugi ključ drži student.
- Konkretan slučaj je vlastiti slučaj podrške u `audit`, ne prijava problema (§3.3).
- Operaterski pristup ima samo vlasnikov račun do pravne osobe (D-262 Q06). Vrijedi li i do potpisa ugovora o obradi, ADR ne određuje (D-305 odnos ostavlja otvorenim); stvarni studenti ionako čekaju ugovor (§3.8).
- Razlog je zatvorena kategorija uz kratak tehnički opis.
- Dopušteni prikazi su samo `saved_text` i `submitted_text`.
- 72 h teče od drugog pristanka; nepotvrđen zahtjev propada nakon 72 h.
- Student vidi razlog (Ductus ADR 6. 11., 4d) jer bez toga pristanak ne bi bio informiran.
- Operater se studentu prikazuje kao uloga s postojanom oznakom, ne imenom.
- Pristup podrške se prikazuje kroz aditivnu rutu, ne proširenjem `work.access.get`.

## 7. Otvoreno za vlasnika

| Oznaka | Pitanje                                                                                                                              | Prijedlog ovog ADR-a                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| O-1    | Potvrđuje li FPZG da pristanak fakulteta daje administrator ustanove, ili ugovor o obradi imenuje drugu osobu (DPO, koordinator)     | Administrator ustanove; pitanje ide u paket za FPZG (Q-3)                                           |
| O-2    | Potvrda ovog ADR-a (D-288: vlasnik potvrđuje)                                                                                        | Potvrditi; tek tada izgradnja                                                                       |
| O-3    | Je li administrator aplikacije operater u smislu D-172 (D-305 otvoreno)                                                              | Ne dok vlasnik ne odluči; zahtjev pokreće samo operaterski račun                                    |
| O-4    | Oblik čitatelja u studentovu dnevniku (pravilo 17 kaže „tko”)                                                                        | Uloga i postojana oznaka operatera, bez imena                                                       |
| O-5    | Aditivna ruta ili promjena `work.access.get`                                                                                         | Aditivna ruta                                                                                       |
| O-6    | Treba li slučaj podrške povezati s prijavom problema (`identity.problem_report`), uz pravilo da čitatelj prijave ne zna podnositelja | Ne zasad; slučaj je samostalan, veza bi tražila pristanak podnositelja i operaterski uvid u prijavu |

Neskladi iz Ductus ADR-a 6. 11. koji nisu dio ovog zadatka (oblik i klasa razloga produljenja 8a i 8b, nesklad C) ostaju otvoreni ondje.

## 8. Što ovaj ADR ne radi

- Ne mijenja kod, migracije, ugovore, `locales/` ni Ductus dokumente (`docs/PRODUCT.md`, `docs/DECISIONS.md`, privacy).
- Ne određuje prijavu, MFA i sesiju operatera osim onoga što su odlučili D-172, D-262 Q06 i D-305.
- Ne daje pravnu kvalifikaciju pristanka ni rokove čuvanja traga (D-29, D-30, D-257: pravnik, DPO i FPZG).
- Plan napada je zaseban issue u Ductusu, naveden u opisu PR-a.
