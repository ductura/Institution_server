# withheld-item

HTTP sloj nad uskraćenim stavkama pravnog zadržavanja (R-152): `GET` i `POST /api/v1/institution/legal-holds/{holdId}/withheld-items`. Pravila odlučuje baza; ovdje su samo okvir zahtjeva i prijevod odgovora u problem+json.

`POST` prima točno `itemType`, `basis` i `itemDate` te neobvezni `requestKey`. Svako drugo polje, pa i svaki tekst rada, je 422. Zadržavanje koje je već skinuto je 409, kao i isti ključ s drugim sadržajem.
