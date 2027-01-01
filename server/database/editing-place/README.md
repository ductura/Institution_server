# Mjesto zadnjeg uređivanja

Priključak za rute `work.editing-place.get` i `work.editing-place.put` iz ugovora [editing-place-v1](../../../docs/contracts/editing-place-v1.md) (ED-POB-10.a, migracija 20270102120000). Svaki poziv je jedna transakcija, a pravo provjeravaju funkcije u shemi `collaboration`.

- `read` vraća samo vlastito mjesto pozivatelja ili `null`.
- `keep` sprema mjesto (vrijedi zadnji upis) ili ga zaboravlja kad je `place` `null`. Neočekivan odgovor baze poništava transakciju.
