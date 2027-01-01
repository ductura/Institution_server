# Promjena vezana na kriterij

Priključak za rute `teacher.change-criteria.get` i `teacher.change-criterion.put` iz ugovora [change-criteria-v1](../../../docs/contracts/change-criteria-v1.md) (OC-60). Svaki poziv je jedna transakcija (`withWork`), a pravo provjeravaju funkcije u shemi `collaboration`.

- `list` vraća veze jednog para verzija i važeću verziju rubrike. Baza uvijek daje bar jedan redak; redak bez bloka znači da veza nema.
- `set` veže jedan blok na kriterij ili mu vezu uklanja kad je `criterionId` `null`. Neočekivan odgovor baze poništava transakciju.
- Dok se zadatak ocjenjuje anonimno, nastavnik rad imenuje oznakom, a `documentId` u odgovoru je ta ista oznaka.
