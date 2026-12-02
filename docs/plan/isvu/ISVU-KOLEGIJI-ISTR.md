# ISVU kolegiji — javno istraživanje i prijedlog pilota

**Stavka:** ISVU-KOLEGIJI-ISTR · odluka FUN2-P2 (29. 11. 2026.)

**Provjera javnih izvora:** 2. 12. 2026.

**Status:** istraživanje spremno za pregled; stvarna integracija ostaje blokirana i predviđena je nakon F4 i općeg pilota (val 22). Ovaj dokument nije ugovor sa Srcem ili FPZG-om, tehnička specifikacija, odobrenje pristupa ni implementacija.

## 1. Što nudi ISVU

Službeni REST API Srca namijenjen je povezivanju informacijskih sustava visokih učilišta. Javna dokumentacija verzije v2 opisuje nastavni plan po akademskoj godini, kolegije po semestru te odvojeni popis upisanih po izvedbi predmeta. Iz toga proizlazi da uvoz kolegija i eventualno usklađivanje upisa jesu moguća područja za analizu, ali dostupnost traženih podataka konkretnom učilištu i precizno podudaranje nije potvrđeno.

Visoka učilišta određuju opseg dopuštenih podataka za pojedini sustav. Postoji zasebno probno okruženje; javne upute upozoravaju da se u njega povremeno prenose produkcijski podaci. Stoga ga ne treba smatrati izvorom sintetičkih podataka samo zato što je probno. Nisu obavljeni nikakvi pozivi prema produkcijskom ili probnom sučelju.

Srce preporučuje povremeno osvježavanje lokalno potrebnih podataka; za neke primjene dnevno osvježavanje je dovoljno. Učestalost eventualnog Ductura uvoza treba dogovoriti s ustanovom prema stvarnoj potrebi, bez pretpostavljanja pristupa ili automatike.

### Službeni izvori

- [Srce – ISVU REST API, informacije](https://www.isvu.hr/api/dokumentacija/informacije.html).
- [Upute za korištenje](https://www.isvu.hr/api/dokumentacija/upute.html): dostupnost probnog okruženja, institucionalne ovlasti i preporuka osvježavanja.
- [Dokumentacija ISVU REST API v2 (HAL)](https://www.isvu.hr/api/dokumentacija/v2-hal/index.html): katalog nastavnog plana.
- [Nastavni plan – predmeti](https://www.isvu.hr/api/dokumentacija/v2-hal/linkovi/nastavniplan/nastavniplanzaakademskugodinu/predmeti/index.html).
- [Nastavni plan – upisani studenti](https://www.isvu.hr/api/dokumentacija/v2-hal/linkovi/nastavniplan/nastavniplanzaakademskugodinu/predmeti/upisanistudenti/index.html).

Ovi izvori potvrđuju javno opisane mogućnosti, ne stvarni pristup, ovlasti, ugovor ili pouzdanost podataka za FPZG.

## 2. Polazište Ducture

[ISVU izvor v1](../../contracts/isvu-v1.md) i [SRV #734](https://github.com/ductura/Institution_server/pull/734) opisuju već spojeni sintetički adapter, ne format stvarnog izvora. Ustanova u produkciji nema aktivnu stvarnu integraciju. Ovaj plan ne mijenja taj ugovor, njegove postavke, sigurnosne provjere ili stanje isključenosti.

[SRV #1186](https://github.com/ductura/Institution_server/pull/1186) već pokriva ručno otvaranje kolegija i postupak zadržavanja/spajanja pod nadzorom administratora. Ručni unos ostaje samostalan, dostupan i siguran rezervni put. Ne pretpostavlja se da se registrirani identiteti Ducture mogu pouzdano povezati s ISVU zapisima; imena nisu dovoljan ključ za uparivanje.

Kanonski [PLAN-MIGRACIJE, val 22](https://github.com/ductura/.github/blob/dd21831150c77f86c46e555342948d09143fd284/docs/plan/PLAN-MIGRACIJE.md) predviđa stvarno povezivanje nakon pilota; [NOVE-FUNKCIJE, val 22](https://github.com/ductura/.github/blob/dd21831150c77f86c46e555342948d09143fd284/docs/plan/NOVE-FUNKCIJE.md) do tada ograničava rad na sučelje i izmišljeni probni izvor, uz preduvjete za stvarno povezivanje. Nije potvrđena novija odluka koja te uvjete ukida.

## 3. Predloženi redoslijed nakon F4 i općeg pilota

| Korak                           | Rezultat prije sljedećeg koraka                                                                                                                                                                                                                     |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 — dogovor s ustanovom         | Pisana ovlast FPZG-a, ugovor sa Srcem i ustanovom, potvrđena procjena učinka na zaštitu podataka (DPIA) i dokumentirana pravna osnova obrade; potvrđeni cilj, odgovornost za podatke, minimalni opseg, dopušteno testno okruženje i način prihvata. |
| 1 — sintetički pregled          | Izmišljeni primjer akademske godine i kolegija; prikaz kandidata za uvoz, bez stvarnih podataka i bez pisanja u ISVU.                                                                                                                               |
| 2 — provjera probne integracije | Tek nakon F4 i općeg pilota te ispunjenja svih preduvjeta koraka 0 i odobrenja stvarne probe; potvrditi koji podaci o kolegijima postoje i kako se razlikuju ponovljene izvedbe, semestri i akademske godine.                                       |
| 3 — kontrolirana usporedba      | Administrator pregledava prijelaz prije prihvaćanja: nov, postojeći, promijenjen, neusklađen ili izostao kolegij. Ručni unos i radovi ostaju očuvani.                                                                                               |
| 4 — razmatranje upisa           | Posebna odluka i potvrda nužnosti; upariti samo odobreni minimalni skup podataka, bez podataka izvan odobrenog opsega.                                                                                                                              |

Prve analize kolegija ne trebaju pojedinačne studentske podatke. Usklađivanje upisa zasebna je faza; ne prikupljaju se ocjene, osobni kontakti, OIB ni nepotrebni podaci. Ne predviđa se upis u ISVU, izmjena korisničkih prava ili automatsko povezivanje po imenu.

## 4. Rizici i kriteriji prihvata

- Odvojene akademske godine i ustanove; nova godina ne prepisuje staru. Ponovljen uvoz ne udvostručuje kolegije.
- Usklađivanje bez tihog brisanja ili prebacivanja korisnika/radova; nejasan, izostao ili promijenjen zapis ide na pregled administratora.
- Ručno otvoren kolegij ostaje dostupan. Konflikt se ne rješava automatski.
- Evidencija ishoda i dijagnostika ne sadrže nepotrebne osobne podatke.
- Privremena nedostupnost izvora ne prekida postojeći rad u Ducturi. U slučaju neuspjeha ostaje prethodno potvrđeno stanje i ručni oporavak.
- Prihvat prve probe: sintetičke godine i kolegiji, ponovljen uvoz bez dupliciranja, promjena godine bez prepisivanja, očuvan ručni unos, jasni neusklađeni zapisi te odvojeni testni podaci. Stvarne provjere tek nakon izričitog dopuštenja.

## 5. Blokade i sljedeća odluka

Javna dokumentacija je pregledana. Nisu potvrđeni pisana ovlast FPZG-a, odobren probni pristup, dopušteni i minimalni opseg podataka, ugovor sa Srcem i ustanovom, DPIA, dokumentirana pravna osnova obrade ni pouzdan način povezivanja/upisa. Svi ti preduvjeti ostaju obvezni prije stvarne probe. Kontaktnu i organizacijsku odluku donosi vlasnik s ustanovom; poruka nije poslana.

Stavka **ISVU-KOLEGIJI-ISTR** ostaje otvorena zbog tih vanjskih preduvjeta. Spajanje ove dokumentacije samo po sebi ne odobrava implementaciju, dohvat stvarnih osobnih podataka, promjenu postavki, nova prava ili deploy. Sljedeći korak je pregled dokumenta i pisana potvrda preduvjeta, tek potom zaseban nalog nakon F4 i općeg pilota (val 22).
