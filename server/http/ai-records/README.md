# Zapis fakulteta o umjetnoj inteligenciji (HTTP)

Tri rute FAK-10-SRV, dio 2a (odluke D-340 i D-341), nad portom `server/database/ai-records`:

- `GET /api/v1/institution/admin/ai-records` (`institution.admin-ai-records.get`): administrator ustanove vidi svaku sastavnicu i njezin važeći zapis, tko ga je objavio i kada je izvor zadnji put uspoređen. Sastavnica bez zapisa ima `record: null`; ne vraća se ni zadani tekst ni tekst drugog fakulteta.
- `PUT /api/v1/institution/admin/ai-records` (`institution.admin-ai-record.put`): objavljuje sljedeću verziju. `expectedVersion` je verzija koju je administrator vidio (0 ako zapisa nema); ako je netko u međuvremenu objavio drugu, odgovor je 409.
- `POST /api/v1/institution/admin/ai-records/check` (`institution.admin-ai-record-check.post`): izvor je ponovno uspoređen, tekst je isti. Nije nova verzija.

Riječ iz rječnika zabranjenih izraza smije stajati samo u stavci označenoj kao doslovan navod (`quote`). Provjerava je `unquotedTerms` iz `server/institution`; odgovor je 422 s popisom `unquoted` (stavka i polje). Naslov stavke nikad nije navod. Naziv dokumenta i mjesto u njemu ne provjeravaju se jer kažu odakle je tekst i pišu se onako kako ih je napisao fakultet.

Zapis je tekst i ništa ne uključuje: što je u zadatku dopušteno određuje sam zadatak. Oba upisa ulaze u admin trag kao `change_institution_settings`.
