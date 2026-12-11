# Tempo pisanja, HTTP rub (SRV-TEMPO-PISANJA-RUTA)

`createWritingPaceRouteFor(main)` montira `student.assignment-writing-pace.get` (`/api/v1/student/assignments/{assignmentId}/writing-pace`) iz `server/contracts/routes/writing-pace.ts`.

- Sec-Fetch-Site, ako je poslan, mora biti točno jedan `same-origin` (403); zatim živi kolačić sjednice (401).
- Tko smije odlučuje baza (`../../database/writing-pace`): samo student s otvorenim članstvom kolegija zadatka, i to samo za vlastiti rad. Nastavnik, drugi kolegij, druga ustanova, nepoznat i neispravan `assignmentId` dobivaju isti 404.
- Odgovor izvan ugovora, čitanje za koje port ne jamči i iznimka su 503; iznimka se prijavljuje.
- Pomagalo za čitanje: ne blokira, ne rangira i ne ocjenjuje (PRODUCT §5).
