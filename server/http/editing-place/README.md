# Mjesto zadnjeg uređivanja

Rute iz ugovora [editing-place-v1](../../../docs/contracts/editing-place-v1.md) (ED-POB-10.a): student sprema gdje je zadnji put uređivao rad i čita to na drugom uređaju. Nastavnik, mentor i svi ostali dobivaju 404, isto kao za nepoznat rad.

- `GET /api/v1/works/{documentId}/editing-place` vraća `{ place, savedAt }`, oboje `null` kad ništa nije spremljeno.
- `PUT` na istoj putanji prima točno `{ place }`; `null` zaboravlja mjesto.
- O pristupu odlučuje baza pri svakom zahtjevu. Odgovor izvan ugovora je 503 i ne šalje se.
