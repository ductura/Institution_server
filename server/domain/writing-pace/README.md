# server/domain/writing-pace

Tempo pisanja (SRV-TEMPO-PISANJA): opseg i rok zadatka pretvoreni u N riječi dnevno, i povijest broja riječi po danu iz već spremljenih verzija. Samo čiste funkcije bez I/O-a i bez čitanja sata; dan je niz `YYYY-MM-DD` koji određuje pozivatelj (zagrebački dan, `../time`).

- **`dailyWordTarget`** (`pace.ts`): što još nedostaje do opsega, podijeljeno na dane do roka (danas i dan roka uključeni), zaokruženo prema gore. Ishodi: `planned`, `reached`, `deadline_passed`, `invalid_input`.
- **`wordsHistory`** (`history.ts`): po jedan redak za svaki dan od `from` do `to`; zadnja verzija dana (najveća revizija) kaže gdje je dan završio, dan bez verzije nosi prethodni. `change` može biti negativan.
- **Dani** (`days.ts`): provjera kalendarskog dana i razlika u danima.

Broj riječi dolazi iz `documentWordCount` (`../document`); ovaj modul ga ne računa. Pomagalo za čitanje, ne dokaz ni ocjena: ne blokira predaju, ne rangira i ne uspoređuje osobe; student i nastavnik vide isti broj. Ništa ne uvozi izvan mape.

## Otvoreno

Ruta i adapter nisu u ovom koraku: broj riječi po verziji traži tijelo svake točke (`app.read_replay_checkpoints`) i novu funkciju čitanja s pravima; to je promjena prava i čeka Danielovo ODOBRENO.
