# Čitanje zbirnog pregleda kolegija

Jedan SQL iskaz preko `withActor` koristi postojeće ovlasti kolegija, radova i predaja. Baza vraća tri brojke i odluku o pristupu. U aktivnom članstvu student se broji jednom, prema najdaljoj etapi na zadacima kolegija. Započeti obuhvaćaju i predane. Probni zadaci ne ulaze u pregled.

Kad nastavnik nema pristup obuhvatu svih radova, aktivnih je studenata manje od pet ili ijedna neprazna etapa ima manje od pet, čitač vraća samo `{ status: "suppressed" }`. Tako ni razlika objavljenih brojeva ne daje malu skupinu.

Uz brojke čitač vraća zbirne uvide iz postojećih čitača (bez novih prava): po kontrolnoj točki koliko je predano na vrijeme, kasnije i nepredano te koliko je studenata dobilo zahtjev za doradu, te raspodjelu vremena predaje (ranije od 48 sati, zadnja 48 sata, nakon roka). Redoslijed je redoslijed kontrolnih točki, bez rangiranja. Blok s ijednom nepraznom ćelijom ispod pet je `suppressed`, a skriveni blok ne ulazi u zbroj raspodjele. Nema podataka po studentu ni AI pokazatelja. Zahtjev za doradu broji samo trenutno stanje.
