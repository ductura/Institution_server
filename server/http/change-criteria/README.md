# Promjena vezana na kriterij

Rute iz ugovora [change-criteria-v1](../../../docs/contracts/change-criteria-v1.md) (OC-60): nastavnik pri usporedbi dviju verzija rada veže promijenjeni blok na jedan kriterij rubrike. Student, drugi nastavnik i svi ostali dobivaju 404, isto kao za nepoznat rad.

- `GET /api/v1/teacher/works/{documentId}/change-criteria?fromRevision=&toRevision=` vraća nastavnikove veze za točno taj par verzija.
- `PUT /api/v1/teacher/works/{documentId}/change-criteria` prima točno `{ fromRevision, toRevision, blockId, criterionId }`; `null` uklanja vezu.
- O pristupu odlučuje baza pri svakom zahtjevu. Odgovor izvan ugovora je 503 i ne šalje se. Poslužitelj kriterij nikad ne predlaže.
