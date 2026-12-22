# server/http/peer-review

Funkcija `createPeerReviewRoutesFor(databases.main)` registrira rute [anonimne recenzije](../../../docs/contracts/peer-review-v1.md) i neobveznu nastavničku provjeru.

- **Oblik:** rukovatelj provjerava oblik zahtjeva. Neispravan id u putanji je 404, a neispravno tijelo 415, 400 ili 422.
- **Pristup:** baza odlučuje tko smije što. Tuđe, nepoznato i neispravno daju isti 404 (C-23).
- **Sukobi (409):** razlog je onaj koji ruta deklarira. Nedeklarirani razlog je 503, a ne sukob pod drugim imenom.
- **Odabir provjere.** Nastavnik je može uključiti pri stvaranju novog kruga. Ažuriranje rasporeda ili mjerila bez polja `moderated` čuva početni izbor. Za pokušaj promjene izbora poslužitelj vraća 422.
- **Pregled i dorada.** Nastavnik zadatka u zasebnom prikazu čita zadnju inačicu recenzije za koju je uključena provjera. Može je odobriti ili uz privatan razlog vratiti recenzentu. Za ponovnu predaju recenzent navodi `previousReviewId`. Nova inačica čeka zasebno odobrenje.
- **Odgovor autora.** Autor vidi odobrenu anonimnu recenziju i može jedanput odgovoriti. Odgovor vide recenzent i nastavnik. Autor ne dobiva razlog vraćanja na doradu.
- **Zapis pogreške** sadrži samo klasu pogreške, bez teksta recenzije, razloga ili odgovora.
- **Stanje `disabled`:** nema fakultetskog prekidača ni u bazi ni u kodu, pa ga rute zasad ne vraćaju.
- **Kalibracija (1.395.0):** pet ruta (uzorak, pregled nastavnika, uzorci i ocjena recenzenta, korisnost autora). Student prije ocjenjivanja uzorka ne dobiva razine nastavnika, a ocjena korisnosti ide recenzentu bez autora. Opis je u `docs/contracts/peer-review-v1.md`.

`peer-review.calibration-sample.post` prima neobvezni `requestKey` (UUID): jedan po pritisku gumba, isti pri ponovnom slanju istog zahtjeva. Isti ključ s istim sadržajem ne upisuje ništa novo, isti ključ s drugim sadržajem je 409; pravo se provjerava prije ključa i ponovno pri ponavljanju. Vrijedi 24 sata, za taj račun i tu radnju.
