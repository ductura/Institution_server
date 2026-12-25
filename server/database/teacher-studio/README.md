# Privatni Studio nastavnika

HTTP rute nastavnika koriste `createTeacherStudio(withActor)`. Svako čitanje ili spremanje čini jednu transakciju. Funkcije u shemi `collaboration` provjeravaju je li prijavljena osoba još uvijek nastavnik tog rada. Svaki nastavnik vidi samo svoje podatke.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- `get` za prazan Studio vraća reviziju 0 i tekst `{}`.
- `save` prima očekivanu reviziju i JSON objekt zapisan kao tekst do 256 KiB u UTF-8. Spremanje povećava reviziju čak i kad nastavnik isprazni Studio. Zastarjela izmjena vraća `conflict`.
- Brisanje podataka rada obuhvaća i Studio. Vrijede iste zabrane brisanja kao za privatne bilješke.

Priključak koristi samo transakciju iz roditeljskog modula baze. Ne čita sadržaj predaje i ne mijenja dokument ni njegovu povijest.
