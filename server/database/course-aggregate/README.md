# Čitanje zbirnog pregleda kolegija

Parametrizirani SQL upiti preko `withActor` koriste postojeće ovlasti kolegija, radova i predaja. Baza vraća tri brojke i odluku o pristupu. U aktivnom članstvu student se broji jednom, prema najdaljoj etapi na zadacima kolegija. Započeti obuhvaćaju i predane. Probni zadaci ne ulaze u pregled.

Kad nastavnik nema pristup obuhvatu svih radova, aktivnih je studenata manje od pet ili ijedna neprazna etapa ima manje od pet, čitač vraća samo `{ status: "suppressed" }`. Tako ni razlika objavljenih brojeva ne daje malu skupinu.

Uz brojke čitač vraća zbirne uvide iz postojećih čitača (bez novih prava): po kontrolnoj točki (uz `assignmentId` zadatka, jer se redni brojevi ponavljaju) koliko je predano na vrijeme, kasnije i nepredano te koliko je studenata trenutačno vraćeno na doradu, te raspodjelu vremena predaje (ranije od 48 sati, zadnja 48 sata, nakon roka). Redoslijed je redoslijed zadataka i točaka, bez rangiranja. Nema podataka po studentu ni AI pokazatelja.

- Mjera je **zadnja predaja**: ponovna predaja nakon zahtjeva za doradu prepisuje vrijeme predaje, pa se student koji je predao na vrijeme, a nakon dorade poslije roka, broji kao kasno. Prva predaja nije dostupna kroz postojeće čitače. Dorada se broji samo kao trenutno stanje, ne kao povijest.
- Blok s ijednom nepraznom ćelijom ispod pet je `suppressed`, a skriveni blok ne ulazi u zbroj raspodjele.
- Svaki blok objavljuje vlastiti broj studenata (`n`). Točka čiji `n` se od bilo koje objavljene brojke kolegija (etape, započeli, ukupno studenata) ili od `n` druge točke razlikuje za 1 do 4 skrivena je cijela. Unutar točke se dorada objavljuje samo ako su predani bez dorade 0 ili barem pet (dorada postoji samo nakon predaje). Vrijeme predaje i rok uzimaju se kao najraniji po studentu neovisno, pa kod više radova istog studenta predaja jednog rada može biti uspoređena s rokom drugog (rubno).
- Ako čitač kontrolnih točaka odbije rad (ZD404), PostgreSQL prekida transakciju. Čitač nakon poništavanja transakcije ponovno provjerava sesiju, pristup i obuhvat kroz `withActor`. Vraća samo novo očitanje osnovnih brojki s praznim uvidima ako je pristup i dalje dopušten. Ostale pogreške prekidaju zahtjev (503).
