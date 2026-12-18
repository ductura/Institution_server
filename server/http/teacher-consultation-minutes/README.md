# server/http/teacher-consultation-minutes

Postavlja tri rute potvrde zapisa konzultacije od nastavnika i preuzimanja potvrđenog zapisnika (SRV-PREDANO-8, Ductus#2074; migracija 20261224010000):

- `POST /api/v1/teacher/works/{documentId}/consultation-records/{recordId}/confirmation` (bez tijela) vraća `201 {confirmedAt, additionCount, taskCount}`; druga potvrda je `409`, preslika prevelika `422`;
- `GET .../consultation-record-confirmations` vraća `200 {confirmations}`;
- `GET .../consultation-records/{recordId}/minutes` vraća JSON datoteku `zapisnik-konzultacija-{heldOn}.json` (`Content-Disposition: attachment`): potvrđena preslika, minuta potvrde i odgovor studenta (ili `null`), nikad autor ni ime.

Kolačić određuje sesiju (401). Pristup odlučuje baza odnosom prema radu, samo strana nastavnika: student, tuđi nastavnik, nepoznat ili neispravan rad, neispravan ili tuđi zapis i još nepotvrđen zapis su isti 404 (C-23). Svako tijelo odgovora provjerava se prema ugovoru prije slanja; redak koji ne odgovara je 503. Podaci idu samo kroz `server/database/consultation-minutes`.
