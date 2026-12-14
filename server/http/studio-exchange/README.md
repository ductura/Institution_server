# Razmjena u Studiju

Na putanji `/api/v1/works/{documentId}/studio-exchange/{lane}` ulogu i vezu s radom utvrđuje baza za svaki zahtjev. Uputu za promjenu treba poslati na istu vrstu razmjene koju navodi tijelo zahtjeva.

- `audio` je zvuk koji nastavnik izričito podijeli s autorom rada. Prije upisa i čitanja provjeravaju se format i veličina zapisa. Potpis spremnika ne jamči da reprodukcija u određenom pregledniku radi.
- `portfolio` sadrži osvrte koje student podijeli s nastavnicima zadatka i njihove odgovore.
- `mentors` daje dvama sudionicima pristup zajedničkoj pripremi upute. Samo ta ruta može vratiti popis dostupnih nastavnika.

`GET` vraća cijeli vidljivi popis. `POST` potvrđuje promjenu bez odjeka sadržaja. Nakon promjene ili sukoba revizija klijent ponovno čita popis. Privatne bilješke nastavnika ostaju odvojene.
