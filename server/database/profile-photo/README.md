# server/database/profile-photo

Port baze vlastite slike profila (SRV-SLIKA, migracija `20261221950000_profile_photo.sql`). Osoba dolazi samo iz sesije; nijedan poziv ne prima drugi račun.

- `read(token)`: slika pozivatelja bez bajtova (`identity.my_profile_photo`) ili `null`.
- `bytes(token, sha256)`: bajtovi i tip samo pod trenutačnim hashom vlastite slike (`identity.my_profile_photo_bytes`); sve drugo je `not_found`, a neispravan hash ne ide u bazu.
- `put(token, write)`: zamjenjuje sliku pozivatelja (`identity.set_my_profile_photo`) i vraća spremljeni redak.
- `remove(token)`: briše sliku pozivatelja (`identity.delete_my_profile_photo`); brisanje kad slike nema nije greška.

ZD401 i ZD422 su ishodi; sve drugo i redak izvan oblika bacaju.
