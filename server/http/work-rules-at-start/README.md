# Pravila s početka zadatka

Ruta iz ugovora [work-rules-at-start-v1](../../../docs/contracts/work-rules-at-start-v1.md) (R-155): `GET /api/v1/works/{documentId}/rules-at-start` vraća verziju pravila fakulteta i profil evidencije koji su vrijedili kad je zadatak nastao, bez obzira na kasnije izmjene. O pristupu odlučuje baza pri svakom zahtjevu; bez prava je 404 kao za nepoznat rad. Odgovor izvan ugovora je 503 i ne šalje se.
