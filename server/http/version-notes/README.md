# Bilješka uz imenovanu verziju

Rute iz ugovora [version-note-v1](../../../docs/contracts/version-note-v1.md) (ED-POB-54-SRV): student čita svoje bilješke uz imenovane verzije rada i jednu po jednu upisuje, mijenja ili briše. Nastavnik, mentor i svi ostali dobivaju 404, isto kao za nepoznat rad.

- `GET /api/v1/works/{documentId}/version-notes` vraća stranicu do 200 bilješki, najnovija verzija prva.
- `PUT /api/v1/works/{documentId}/checkpoints/{revision}/note` prima točno `{ note }`; `null` briše bilješku, i uz verziju bez naziva ili nakon predane. Tko je izašao iz tima ili kolegija briše samo bilješku koju je sam zapisao.
- O pristupu odlučuje baza pri svakom zahtjevu. Odgovor izvan ugovora je 503 i ne šalje se.
