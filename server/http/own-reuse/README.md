# own-reuse

`GET /api/v1/student/works/{documentId}/own-reuse/{earlierDocumentId}` (`student.work-own-reuse.get`; ED-NOV-05-SRV). Tanki HTTP rub: mjesta na kojima studentov rad ponavlja njegov vlastiti, ranije predani rad.

- **Tko:** samo student kojemu pripadaju oba rada. Odluku donosi baza (`app.read_own_reuse_sources`); nastavnik, drugi student, timski rad i nepoznat rad dobivaju isti 404.
- **Što:** samo mjesta poklapanja (`places`) i `more` kad ih ima još. Odgovor nema postotka, broja ni ocjene sličnosti.
- **Granice:** po osobi 30 usporedbi u 10 minuta i jedna istodobno (429 s `Retry-After`), a cijeli proces dvije istodobno (503 s `Retry-After`). Zahtjev koji baza odbije ne troši mjesto. Tekst dulji od granice je 422 `too_large`, prezentacija i tablica 422 `invalid_input`.
- **Zapis:** ništa se ne sprema. Tekst, mjesta i oznake radova ne idu u log.

Poklapanje je u `server/domain/own-reuse`, čitanje dokaza u `server/evidence/own-reuse`, a granice broji `server/traffic/person-limits.ts`.
