# rubric-variants

HTTP rub rubrike zadatka na drugim jezicima i u jednostavnom jeziku (OC-225, OC-226, OC-309), ispod `/api/v1/teacher/assignments/{assignmentId}/rubric`:

- `GET /variants` i `PUT /variants`: nastavnik čita sve inačice i dodaje tekst jedne; novi tekst uvijek je nepotvrđen
- `POST /variants/confirmation`: nastavnik potvrđuje točno onu reviziju koju je pročitao
- `PUT /language`: jezik same rubrike, koja je jedini mjerodavan tekst

Student čita samo potvrđene inačice zadnje verzije (`GET /api/v1/student/assignments/{assignmentId}/rubric/variants`).

Tko smije i je li tekst ista rubrika drugim riječima odlučuje baza (`server/database/rubric-variants`): 404, 409 i 422. Bodovi i težine nisu u tijelu pa su izvan ugovora (422). Prihvaćen upis bilježi `assignment_changed`. Odgovor izvan ugovora ili iznimka je 503 i prijavljuje se.

Testovi: `index.integration.test.ts` provjerava rub nad vektorima ugovora, `rubric-variants.pg.integration.test.ts` rute, port i bazu zajedno.
