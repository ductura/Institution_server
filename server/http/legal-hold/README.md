# legal-hold

HTTP sloj nad pravnim zadržavanjem (SRV-1306, nad SRV-1305): `GET` i `POST /api/v1/institution/legal-holds` i `POST /api/v1/institution/legal-holds/{holdId}/release`. Pravila (samo administrator ustanove, isti administrator ne skida vlastito zadržavanje) odlučuje baza; ovdje su samo okvir zahtjeva i prijevod odgovora u problem+json.

`POST /api/v1/institution/legal-holds` prima neobvezni `requestKey` (UUID): jedan po pritisku gumba, isti pri ponovnom slanju istog zahtjeva. Isti ključ s istim sadržajem ne upisuje ništa novo, isti ključ s drugim sadržajem je 422; pravo se provjerava prije ključa i ponovno pri ponavljanju. Vrijedi 24 sata, za taj račun i tu radnju.
