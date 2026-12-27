# Bilješka uz imenovanu verziju

Priključak za rute `work.version-notes.get` i `work.version-note.put` iz ugovora [version-note-v1](../../../docs/contracts/version-note-v1.md) (ED-POB-54-SRV, migracije 20261229120000 i 20261229150000). Svaki poziv je jedna transakcija, a pravo provjeravaju funkcije u shemi `collaboration`.

- `list` traži jedan redak više od stranice i po njemu zna postoji li sljedeća.
- `set` upisuje bilješku ili je briše kad je `note` `null`; brisanje ne traži naziv verzije, a autoru bilješke ostaje i nakon izlaska iz tima ili kolegija. Neočekivan odgovor baze poništava transakciju.
- `isVersionNote` je isto pravilo kao `collaboration.is_version_note`.
