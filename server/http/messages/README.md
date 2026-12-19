# Poruke među ulogama (HTTP)

PORUKE-SRV (Ductus#2071). Port: `../../database/messages`, migracija 20261223330000.

- `GET /api/v1/conversations`: vlastiti razgovori, najnovija aktivnost prva, stranica od 50 (`?before=`, `nextBefore`); svaki s članovima, najnovijom porukom i brojem nepročitanih.
- `POST /api/v1/conversations`: novi razgovor s prvom porukom (`participantIds`, neobavezan `title`, `body`). Jedan drugi član bez naslova je izravni razgovor; ako par već ima razgovor, poruka ide u njega. Uspjeh 201 `{conversation, message}`.
- `GET /api/v1/conversations/{conversationId}/messages` i `POST` na istu putanju: poruke razgovora (najnovije prve, stranica od 50) i nova poruka (201 `{message}`).
- `POST /api/v1/conversations/{conversationId}/read`: razgovor je pročitan do najnovije poruke; vlastite obavijesti o njemu postaju pročitane. Uspjeh 204.
- `GET /api/v1/notifications/conversation-messages`: vlastite obavijesti o novoj poruci (samo identifikatori: razgovor i poruka). Opći popis (`notifications.list.get`) tu vrstu izostavlja.
- Odnos odlučuje baza (C-23): nečlan, nepoznat id i račun druge ustanove dobivaju isti 404. Tijelo izvan ugovora je 422 prije upisa, krivi sadržaj tipa 415, prekoračena učestalost 429. GET razgovora s druge stranice (`sec-fetch-site`) je 403 prije čitanja.
- Svaki JSON odgovor provjerava se prema ugovoru prije slanja; odgovor izvan ugovora je 503.
- `POST /api/v1/conversations/{conversationId}/mute` (`{duration: "eight_hours" | "week" | "always" | null}`) i `POST .../archive` (`{archived: boolean}`): član utišava ili arhivira razgovor samo za sebe (POST-SRV-PORUKE-UTISAJ, migracija 20261225290000); `null` i `false` to poništavaju. Uspjeh 200 sa stanjem člana. Nečlan i nepoznat id dobivaju isti 404, tijelo izvan ugovora 422 prije baze.
