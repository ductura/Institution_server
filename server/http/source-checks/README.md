# Provjere izvora

Rute iz ugovora [source-checks-v1](../../../docs/contracts/source-checks-v1.md) (R-8). `POST /api/v1/works/{documentId}/sources/{sourceId}/checks` pita Crossref i OpenAlex o spremljenom izvoru vlastitog rada i ishod sprema s vremenom; `GET /api/v1/works/{documentId}/source-checks` vraća sve provjere studentu, nastavniku zadatka i mentoru. Prije vanjskog upita baza potvrđuje da je izvor pozivateljev, a vrata prema van ista su kao kod ostalih upita u kataloge (D-201, D-232). Odbijanje, isključena provjera i prebrz poziv ne spremaju ništa.
