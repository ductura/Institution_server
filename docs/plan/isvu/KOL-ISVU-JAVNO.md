# ISVU — javni podaci o kolegiju: može li se uvoziti automatski

**Stavka:** KOL-ISVU-JAVNO-ISTR · „Stranica kolegija”, varijanta b (Daniel, 6. 12. 2026.)

**Provjera javnih izvora:** 6. 12. 2026. (samo čitanje javnih stranica i javne dokumentacije, ručno, bez prijave, bez masovnog dohvata)

**Status:** istraživanje za pregled. **Preporuka: automatski uvoz s javnih ISVU stranica NIJE dopušten.** Za ostatak pitanja vidi BLOK u §6. Dokument nastavlja [ISVU-KOLEGIJI-ISTR](ISVU-KOLEGIJI-ISTR.md) i ne mijenja [ugovor izvora ISVU v1](../../contracts/isvu-v1.md). Nije ugovor sa Srcem ili FPZG-om ni odobrenje pristupa.

## 1. Što je provjereno i kako

| Što                                | Kako                                                                                               | Rezultat                                                                |
| ---------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `robots.txt`                       | jedan GET na `https://www.isvu.hr/robots.txt`                                                      | vidi §2                                                                 |
| ulaz u javni dio                   | GET `https://www.isvu.hr/javno/hr/` (jedan zahtjev)                                                | statična stranica koja preusmjerava na Srce                             |
| korijen `/javno/`                  | jedan GET                                                                                          | `403 Forbidden`                                                         |
| modul „Visoka učilišta”            | GET `https://www.isvu.hr/visokaucilista/hr/pocetna`                                                | popis ustanova po vrsti i mjestu, bez kolegija                          |
| upute i dokumentacija REST         | GET stranice `upute.html` i tri stranice HAL dokumentacije v2 (javne, bez prijave)                 | vidi §4                                                                 |
| REST API bez prijave               | jedan GET na `https://www.isvu.hr/api/robots.txt` (da se potvrdi odgovor, ne da se dohvate podaci) | `401 Unauthorized`                                                      |
| Srceov wiki „ISVU Otvoreni podaci” | GET `https://wiki.srce.hr/display/TUT/ISVU+Otvoreni+podaci` (dvaput)                               | **nije dohvaćeno**: veza prekinuta (connection reset) iz ovog okruženja |

Nije dohvaćena nijedna stranica izvedbenog plana neke ustanove, nije otvoren nijedan stvarni kolegij ni nastavnik, nije spremljen nijedan osobni podatak. Primjeri oblika u §4 su iz javne dokumentacije (izmišljeni primjeri Srca), ne iz stvarnih podataka.

## 2. `robots.txt` i uvjeti korištenja

Točan sadržaj `https://www.isvu.hr/robots.txt` (6. 12. 2026.):

```
User-Agent: *
Allow: /
Disallow: /javno/
```

- **`Disallow: /javno/` vrijedi za sve botove.** To je povijesni korijen javnih ISVU stranica (`/javno/hr/…`). Automatski dohvat sadržaja pod `/javno/` protivi se `robots.txt`-u. Ductura ga ne smije obilaziti, ni rijetko, ni „samo za jednu ustanovu”.
- Sama ulazna stranica `/javno/hr/` danas samo preusmjerava na Srceovu stranicu o ISVU-u (`https://www.srce.unizg.hr/isvu`). Nisam našao javnu stranicu koja bi „izvedbeni plan nastave” FPZG-a davala kao stabilan, dokumentiran javni resurs.
- **Uvjeti korištenja javnih stranica nisu pronađeni.** Na ulaznim stranicama nema poveznice na uvjete korištenja ni na licencu podataka. Izjava o pristupačnosti postoji, ali nije uvjet korištenja. Jedini povezani dokument je Pravilnik o radu Centra podrške ISVU (o podršci, ne o dohvatu podataka). Wiki „ISVU Otvoreni podaci” bi mogao imati licencu i oblik otvorenih podataka, ali nije bilo moguće dohvatiti ga (§1) pa to ostaje nepotvrđeno.
- Bez jasnog dopuštenja izvora, šutnja uvjeta korištenja nije dopuštenje. Zato je zaključak §5 „nije dopušten”, a ne „dopušten uz oprez”.

## 3. Što javno stoji za traženih pet polja

Ono što sam mogao potvrditi, a što ne:

| Polje             | Javna stranica (bez prijave)               | REST API v2 (iza prijave ustanove)                                                                                                                |
| ----------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| ECTS              | nije potvrđeno (nema dohvatljive stranice) | `ects` na predmetu i na komponenti izvedbe (decimalni broj, npr. `2`, `7.0`, `7.5`)                                                               |
| semestar          | nije potvrđeno                             | redni broj semestra u putanji plana (`…/akademskagodina/{god}/semestar/{n}/predmeti`)                                                             |
| obvezni / izborni | nije potvrđeno                             | nije izravno na resursu predmeta; izborne grupe su zasebni resursi (`ess/grupeizbornihpredmeta`), `polazeSe` i `ulaziUProsjek` **nisu** obveznost |
| nositelj          | nije potvrđeno                             | `izvodjac` s `oznaka`, `ime`, `prezime`, `redniBrojNositelja` (1 = nositelj)                                                                      |
| satnica P/S/V     | nije potvrđeno                             | `opterecenja[]` po komponenti: `vrstaNastaveNaVU.oznaka` (npr. `P`, `A`) i `satiUkupno`                                                           |

Važno: **sati su po vrsti nastave ustanove (`vrstaNastaveNaVU`), ne fiksno P/S/V.** Dokumentacija u primjeru ima `P` (predavanja) i `A` (auditorne vježbe). Preslikavanje na P/S/V ovisi o katalogu vrsta nastave FPZG-a i mora se potvrditi, ne pretpostaviti.

Zaključak: za pet traženih polja **ne postoji potvrđen, dokumentiran i dopušten javni izvor bez prijave**. Jedini dokumentirani oblik je REST API, a on traži Basic Authentication i ovlasti ustanove.

## 4. Adrese i oblik (javna dokumentacija REST API-ja v2)

Ovo je opis oblika iz javne dokumentacije, ne dopuštenje za poziv. Pozivi traže prijavu i pisanu ovlast ustanove (ISVU-KOLEGIJI-ISTR §3, korak 0).

- Produkcija `https://www.isvu.hr/api/`, probni sustav `https://www.isvu.hr/apiproba/`. Probni sustav povremeno dobiva kopiju produkcijskih podataka pa se ne smatra izmišljenim.
- Popis predmeta u semestru: `/api/vu/{vu}/nastavniplan/akademskagodina/{god}/semestar/{n}/predmeti` → retci `{sifra, naziv, _links}`.
- Detalji predmeta: `/api/vu/{vu}/nastavniprogram/predmet/sifra/{sifra}` → `sifra`, `kratica`, `ects`, `ulaziUProsjek`, `polazeSe`, `iskljucivoKontinuiranoPracenje`, `nazivi[]` (`hr`/`en`), `izvedbe[].komponente[].opterecenja[]`, ustrojstvena jedinica, ISCED polje.
- Predmet u akademskoj godini: `…/nastavniprogram/predmetuakademskojgodini` (opisi, literatura, jezici, ishodi učenja) i `…/izvodjac` (nositelj).
- Autentikacija: svaki zahtjev Basic Authentication; ovlasti po ustanovi, kategoriji podataka i metodi.
- Ograničenja: po rasponu IP adresa klijenta (`403`), ukupni dnevni broj zahtjeva ustanove `200 × broj_predmeta + 200 × broj_studenata` (`429`), preopterećenost sustava (`503`, korisnici ostalih ISVU modula imaju prednost).
- Zaglavlja nisu pregledavana (nema prijave). `robots.txt` za `/api/` odgovara `401`, pa se pravila za API ne mogu iščitati iz njega; vrijede upute Srca.

## 5. Zaključak i preporuka

**Automatski uvoz s javnih ISVU stranica: NIJE dopušten.**

1. `robots.txt` zabranjuje `/javno/` svim botovima.
2. Uvjeti korištenja i licencija nisu pronađeni, pa se dopuštenje ne smije pretpostaviti.
3. Za pet polja nije potvrđena nijedna javna stranica stabilnog oblika; dokumentirani izvor je REST API iza prijave, što je izvan ove stavke (zabranjeno ovim nalogom).
4. Autorizirani put postoji i legitiman je, ali nije javni: REST API uz pisanu ovlast FPZG-a, što je već korak 0 u ISVU-KOLEGIJI-ISTR i ostaje nakon F4 i općeg pilota (val 22).

Zato „Stranica kolegija” (varijanta b) **ne smije ovisiti o automatskom dohvatu**. Izvor tih polja do tada je **ručni unos nastavnika ili administratora** (već postoji kroz SRV #1186), s neobveznim poljima.

### Što ako polje nedostaje

- Nijedno od pet polja nije obvezno za objavu stranice kolegija. Nedostaje li polje, stranica ga ne prikazuje i ne piše „0” ni „nepoznato” kao vrijednost.
- Nedostajući ECTS ne računa se kao 0; nedostajući nositelj ne zamjenjuje se nastavnikom koji je prvi na popisu; nedostajuća satnica ne ide u zbroj.
- Obveznost (obvezni/izborni) se ne izvodi iz `polazeSe` ni `ulaziUProsjek`.
- Višestruke izvedbe istog predmeta ili ECTS koji se razlikuje po komponenti (u primjeru POST-a iz dokumentacije predmet ima `7.0`, a komponenta `7.5`) ne spajaju se tiho; neslaganje ide na pregled administratora.

### Rizici

- Pravni/uvjeti: obilazak zabranjenog puta mogao bi dovesti do blokade IP adrese Ducture i do spora sa Srcem; to bi pogodilo i kasniju legitimnu integraciju.
- Točnost: javni prikazi i API se mogu razlikovati; a ECTS je decimalan.
- Osobni podaci: imena nositelja su javna, ali ostali podaci o nastavnicima (oznaka, e-pošta, dozvole) ne ulaze u uvoz.
- Učestalost: da se jednom dogovori API, Srce preporučuje osvježavanje povremeno (dnevno gdje je dovoljno), uz dnevno ograničenje broja zahtjeva ustanove.

## 6. BLOK i pitanje za Daniela

**BLOK (uvjeti korištenja nisu jasni):** nije pronađen tekst uvjeta korištenja javnih ISVU stranica, a `robots.txt` zabranjuje `/javno/`. Wiki „ISVU Otvoreni podaci” nije bio dohvatljiv.

**Pitanje za Daniela:** hoće li vlasnik pisanim upitom Srcu (isvu@srce.hr) ili FPZG-u potvrditi (a) postoji li javni, dopušteni, strojno čitljiv izvor izvedbenog plana (npr. „ISVU Otvoreni podaci”) s licencijom, i (b) smije li Ductura koristiti REST API za ova polja? Poruka nije poslana. Do odgovora stranica kolegija koristi samo ručni unos.

## 7. Popis polja za KOL-SRV-ISVU-UVOZ

Primjenjivo **tek** kad izvor bude dopušten (autorizirani REST API ili izričito dopušten otvoreni skup); do tada uvoza nema. Sva polja su neobvezna i iz jednog izvora po izvedbi.

| Polje u Ducturi      | Izvor (REST v2)                                              | Napomena                                                                         |
| -------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `sourceCourseKey`    | `sifra` (+ `vu`, akademska godina, semestar)                 | ključ je trojka/četvorka, ne naziv; nova godina ne prepisuje staru               |
| `name`               | `nazivi[]` za `hr`, rezervno `en`                            | ne uparivati po nazivu                                                           |
| `shortName`          | `kratica`                                                    |                                                                                  |
| `ects`               | `ects` predmeta (zbroj komponenti samo ako se slažu)         | decimalni; nedostaje → prazno, ne 0                                              |
| `semester`           | redni broj semestra iz putanje plana                         | cijeli broj ≥ 1; iz plana, ne iz naziva                                          |
| `mandatory`          | **ne uvoziti dok se ne potvrdi izvor** (izborne grupe `ess`) | ne izvoditi iz `polazeSe`/`ulaziUProsjek`; do potvrde ručni unos                 |
| `holderName`         | `izvodjac` s `redniBrojNositelja = 1` (`ime` + `prezime`)    | samo ime nositelja; nikakva `oznaka`, e-pošta ni dozvole                         |
| `hoursByKind`        | `opterecenja[]`: `vrstaNastaveNaVU.oznaka` + `satiUkupno`    | preslikavanje oznaka na P/S/V mora potvrditi FPZG; nepoznata oznaka → na pregled |
| `organizationalUnit` | `ustrojstvenaJedinicaKojaIzvodiNastavu.naziv`                | neobvezno                                                                        |

Ne uvoze se: popis upisanih, ocjene, e-pošte, OIB, ISVU oznake djelatnika, dozvole djelatnika.

Prihvat za KOL-SRV-ISVU-UVOZ: ponovljen uvoz ne udvostručuje; nedostajuće polje ostaje prazno; ručno uneseno se ne prepisuje (konflikt ide na pregled); isključeno (`off`) po zadanom, kao u [ugovoru v1](../../contracts/isvu-v1.md); testovi samo sa sintetičkim podacima.
