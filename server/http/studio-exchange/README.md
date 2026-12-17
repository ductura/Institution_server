# Razmjena u Studiju

Na putanji `/api/v1/works/{documentId}/studio-exchange/{lane}` ulogu i vezu s radom utvrđuje baza za svaki zahtjev. Uputu za promjenu treba poslati na istu vrstu razmjene koju navodi tijelo zahtjeva.

- `audio` je zvuk koji nastavnik izričito podijeli s autorom rada. Prije upisa i čitanja provjeravaju se format i veličina zapisa. Potpis spremnika ne jamči da reprodukcija u određenom pregledniku radi.
- `private` sadrži privatne osvrte autora rada. Samo autor ih može pročitati, spremiti, obrisati ili podijeliti. Naredba `share` prenosi cijeli osvrt u `portfolio` bez stvaranja duplikata.
- `portfolio` sadrži osvrte koje student podijeli s nastavnicima zadatka i njihove odgovore. Naredba `withdraw` vraća osvrt u privatne zapise bez povratne informacije. Naredba `revoke` trajno uklanja zapis iz odabrane zbirke.
- `mentors` daje dvama sudionicima pristup zajedničkoj pripremi upute i povijesti do 50 vraćenih prijedloga s napomenama. Samo ta ruta može vratiti popis dostupnih nastavnika.

`GET` vraća cijeli vidljivi popis. `POST` potvrđuje promjenu bez odjeka sadržaja. Nakon promjene ili sukoba revizija klijent ponovno čita popis. Privatne bilješke nastavnika ostaju odvojene.
