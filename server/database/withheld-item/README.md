# Uskraćene stavke

`createWithheldItems` poziva `app.withheld_items` i `app.record_withheld_item` (R-152). Zapis je vezan uz pravno zadržavanje i sadrži samo vrstu stavke, njezin datum, osnovu uskrate, tko ju je zapisao i kada; polja za tekst nema. Ovlast (potvrđeni administrator ustanove) i pravilo da se nova stavka zapisuje samo dok zadržavanje traje provjerava baza; popis ostaje čitljiv i nakon skidanja. Zapis se ne mijenja i ne briše.

Datum koji ne postoji u kalendaru adapter šalje kao `null`, pa baza prvo odgovori smije li pozivatelj zapisivati, a tek onda da je unos neispravan. Pravila ključa zahtjeva: [server/database/README.md](../README.md), „Ključ zahtjeva”.
