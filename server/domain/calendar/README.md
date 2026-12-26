# server/domain/calendar

Stalna veza kalendara za studenta (STU-KALENDAR-VEZA, Design Studio c.7630015676, vlasnik 11. 12. 2026., Ductus#2071): pretplata u Google ili Outlook kalendaru umjesto jednokratnog izvoza. Bez I/O-a; bazu čita `server/database/calendar-feed.ts`, a rute su u `server/http/calendar-feed.ts`.

- `renderDeadlineCalendar(deadlines, words, now)`: tekst iCalendar (RFC 5545). Jedan `VEVENT` po roku, u UTC-u i bez trajanja; naslov zadatka i naziv kolegija (za mentorski rad riječ iz kataloga). Nikad ime ni id osobe ni stanje predaje. Retci završavaju s CRLF i lome se na 75 okteta bez rezanja znaka; tekst se escapea (`\\`, `;`, `,`, novi red), ostali kontrolni znakovi se izbacuju.
- `newCalendarFeedToken()`: tajna veze, 32 slučajna bajta u base64url (43 znaka). `calendarFeedTokenHash(token)`: SHA-256 tajne; samo on ide u bazu. `isCalendarFeedToken(value)`: oblik tajne.

Veza može vrijediti samo za odabrane kolegije (STE-KAL-1-SRV, `POST /api/v1/student/calendar-feed/courses` s `courseIds`): svaki mora biti kolegij u koji je student upisan, inače je odgovor isti 404 i postojeća veza ostaje. Bez popisa (`POST /api/v1/student/calendar-feed`) veza drži sve kolegije i mentorske radove, kao prije. Odabir samo sužava: članstvo se provjerava pri svakom čitanju, pa kolegij koji student napusti ispada iz veze, a mentorski rad nije u njoj.
