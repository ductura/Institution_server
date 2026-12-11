# server/domain/calendar

Stalna veza kalendara za studenta (STU-KALENDAR-VEZA, Design Studio c.7630015676, vlasnik 11. 12. 2026., Ductus#2071): pretplata u Google ili Outlook kalendaru umjesto jednokratnog izvoza. Bez I/O-a; bazu čita `server/database/calendar-feed.ts`, a rute su u `server/http/calendar-feed.ts`.

- `renderDeadlineCalendar(deadlines, words, now)`: tekst iCalendar (RFC 5545). Jedan `VEVENT` po roku, u UTC-u i bez trajanja; naslov zadatka i naziv kolegija (za mentorski rad riječ iz kataloga). Nikad ime ni id osobe ni stanje predaje. Retci završavaju s CRLF i lome se na 75 okteta bez rezanja znaka; tekst se escapea (`\\`, `;`, `,`, novi red), ostali kontrolni znakovi se izbacuju.
- `newCalendarFeedToken()`: tajna veze, 32 slučajna bajta u base64url (43 znaka). `calendarFeedTokenHash(token)`: SHA-256 tajne; samo on ide u bazu. `isCalendarFeedToken(value)`: oblik tajne.
