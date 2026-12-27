# Bilješka uz imenovanu verziju

Priključak za rute `work.version-notes.get` i `work.version-note.put` iz ugovora [version-note-v1](../../../docs/contracts/version-note-v1.md) (ED-POB-54-SRV, migracija 20261229120000). Svaki poziv je jedna transakcija, a pravo provjeravaju funkcije u shemi `collaboration`.

- `list` traži jedan redak više od stranice i po njemu zna postoji li sljedeća.
- `set` upisuje bilješku ili je briše kad je `note` `null`; brisanje ne traži naziv verzije. Neočekivan odgovor baze poništava transakciju.
- `isVersionNote` je isto pravilo kao `collaboration.is_version_note`.
