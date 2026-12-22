# Zapečaćene procjene u Studiju

Ductura Studio 60, funkcije 23 (usporedba samoprocjene i procjene mentora), 37 (prvo metodologija) i 38 (što smo razumjeli). Na putanji `/api/v1/works/{documentId}/studio-assessments` ulogu i vezu s radom utvrđuje baza za svaki zahtjev.

- `open`: nastavnik otvara krug za kriterij (`rubric`), metodologiju (`method`) ili jedan odlomak (`understanding`). Odlomak se navodi samo oznakom čvora; tekst rada se ovdje ne sprema.
- `answer`: autor ili nastavnik koji je otvorio krug predaje svoj odgovor jednom. Kriterij i metodologija traže razinu (`revisit`, `partial`, `met`), razumijevanje je nema.
- `withdraw`: nastavnik povlači svoj krug dok autor nije odgovorio.

`GET` vraća vlastiti odgovor, odgovor druge strane tek nakon vlastite predaje i `otherAnswered`. `POST` potvrđuje promjenu bez odjeka sadržaja. Drugi nastavnici rada ne vide tuđe krugove. Slijepi pregled (13) koristi privatni Studio nastavnika, a vršnjački pregled (26) postojeće rute vršnjačkog pregleda.
