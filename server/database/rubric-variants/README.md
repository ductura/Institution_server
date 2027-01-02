# rubric-variants

Port za rubriku zadatka na drugim jezicima i u jednostavnom jeziku (migracija 20270102260000).

- Mjerodavna je uvijek sama rubrika (`../assignment-rubric`), a zadatak pamti na kojem je jeziku. Dok jezik nije zadan, inačica se ne može spremiti.
- Inačica ima iste kriterije istim redom i opis razine točno ondje gdje ga ima rubrika. Nosi samo riječi: težine i bodovi ostaju u rubrici. Svaka razlika je `ZD422`.
- Svaki spremljeni tekst je nova, nepotvrđena revizija. Student čita samo potvrđenu zadnju reviziju napisanu za zadnju verziju rubrike, pa novi tekst odmah skriva prethodni potvrđeni.
- Potvrda vrijedi za jednu reviziju i upisuje se jednom, s osobom i vremenom. Poslužitelj ne provjerava stručnost: nastavnik zadatka jamči da je provjera obavljena.
- Nova verzija rubrike ne prenosi inačice. Nastavnik stare i dalje čita, kao predložak za novi prijevod.
- Kopija zadatka dobiva rubriku, ali ne i njezin jezik ni inačice.

Pristup i povijest provjerava `db/main/tests/603-assignment-rubric-variants.sql`.
