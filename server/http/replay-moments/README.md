# Mjesta komentara i izjava u reprodukciji

Ruta iz ugovora [replay-moments-v1](../../../docs/contracts/replay-moments-v1.md) (R-13-SRV): `GET /api/v1/works/{documentId}/replay-moments` govori uz koju reviziju stoji koji komentar i odgovor te koje su predaje nosile potvrđenu izjavu. Odgovor nema teksta, autora, vremena ni ID-a predaje. O pristupu odlučuje baza pri svakom zahtjevu; bez prava je 404 kao za nepoznat rad. Odgovor izvan ugovora je 503 i ne šalje se.
