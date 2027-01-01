# Podaci za repozitorij uz završni ili diplomski rad

`createRepositoryDetailsStore` (ED-NOV-02-SRV) čita i piše samo kroz RPC-e `app.read_repository_details` i `app.save_repository_details` iz migracije `20261231180000_repository_details.sql`. Pristup ima samo student vlasnik rada; mentor, administrator i svi ostali dobivaju isti odgovor kao za nepoznat rad. Zapis se zamjenjuje cijeli, samo na verziji koju je uređaj zadnju pročitao. Tekst se prije upisa svodi na NFC.

`required` dolazi iz potvrđenih pravila fakulteta (`readRepositoryRequired`, `server/domain/lekta/repository-required.ts`). Samo obavještava studenta: nijedan upis se zbog njega ne odbija.
