# Sažetak procesa (N-10)

Nastavnik zadužen za rad i student vlasnik dobivaju isti sažetak iz postojećeg izvora koji zapisuje nastavnički pristup. Za predani rad izvor čitanje ograničava na predanu reviziju.

Aktivno vrijeme uređivanja broji minute obuhvaćene sesijama samo jednom. Izostavlja praznine u zapisu i cijele stanke dulje od pet minuta između zabilježenih odsječaka. Stanka od točno pet minuta ostaje uračunata. Ne procjenjujemo stanke unutar jednog odsječka. Granica sesije ostaje zasebna postavka. Sažetak nosi lijepljenja iznad praga i praznine u zapisu. Uvozi i prijenosi iz pomoćnika navode se po vrsti i vremenskom rasponu odsječka kad ih evidencija sadrži.

Odgovor nosi i najveći pojedinačni umetak u znakovima, bez obzira na prag, te broj zabilježenih izmjena koje uklanjaju tekst (PRIKAZ-RADA-SRV-POLJA, odluka 4. 12.). Oba broja broje samo zabilježene radnje, nikad vrijeme ni ritam. Sažetak `ductus-process-summary-v1` ostaje isti.

## Aktivno vrijeme sesije reprodukcije (PL-3R03)

U API-ju 1.671.0 klijent može tijelu zahtjeva `projection.process-summary-details.post` uz `documentId` dodati `replayHead` s poljima `segmentHash` i `segmentCount` iz glave otvorene reprodukcije. Stari zahtjev dobiva nepromijenjen odgovor. Poslužitelj koristi postojeće provjereno čitanje sažetka, bez dodatnog čitanja zapisa i bez izlaganja identifikatora sesije.

Polje `replayActivity` izostaje za prazan ili nepotpun zapis, rad imenovan anonimnom oznakom i nepodudarnu glavu. Za potpuni zapis na traženoj glavi sadrži `segmentHash`, `segmentCount` i `sessions`. Prije prikaza klijent uspoređuje oba polja glave te sve uključive raspone `firstIndex` i `lastIndex` s popisom na prvoj stranici reprodukcije. Ako nedostaje podudarnost ili cjelovitost, aktivno vrijeme ostaje nepoznato.

Rasponi slijede [sesije reprodukcije](../../../docs/contracts/replay-sessions-v1.md) prema D-239. Sažetak grupira opažanja zasebno prema P-01 s uobičajenim pragom od 30 minuta. Redni brojevi tih dvaju popisa nisu ključ za spajanje. `activeMinutes` broji opažene minute unutar jednog otvaranja prema istom pravilu od pet minuta kao ukupno vrijeme, ne prema vremenima primitka. Preklapanje unutar jednog otvaranja broji se jednom. Kad se aktivni rasponi različitih otvaranja preklapaju, za svako od njih izostaje trajanje jer se zajedničke minute ne mogu jednoznačno pripisati. Nula je poznato trajanje u razlučivosti zapisa. Zbroj trajanja otvaranja ne zamjenjuje postojeću ukupnu mjeru.

Odsutnost unutarnjih rupa nije dovoljna ako se prvi zapis nastavlja na raniji rad. Redni broj prve promjene mora biti 1 i prvi otisak dokumenta mora odgovarati nultoj verziji za format uređivanja koji reprodukcija čita. U suprotnom izostaje cijelo polje `replayActivity`.

Kad je stanka dulja od `summary.sessions.breakAboveMinutes`, otvaranje dobiva i `parts` za prikaz pojedinih kartica. Svaki dio sadrži apsolutne uključive indekse `firstIndex`, `lastIndex` i svoje `activeMinutes`. Dijelovi pokrivaju otvaranje bez rupa i preklapanja. Stanka točno na pragu ostaje u istoj kartici. Naknadno primljen odsječak može popuniti vremenski razmak. Ako se vremenske skupine ne mogu podijeliti u uzastopne raspone potvrđenog slijeda, otvaranje ostaje samo s granicama, bez podjele i trajanja.
