# server/http/event-explanations

Postavlja dvije rute objašnjenja događaja vremenskog tijeka (NF-STUDENT-OBJASNJENJE, `student-objasnjava-proces`; Daniel 8. 12. 2026.; migracija `20261221960000`):

- `GET /api/v1/works/{documentId}/event-explanations` vraća `200 {explanations: [{explanationId, eventId, context, text, supersedes, createdAt}]}`, cijeli trag od najstarijeg, vlasniku rada i čitateljima rada (nastavnik kolegija, nastavnik seminarske grupe, mentor);
- `POST` na isti put prima `{eventId, context, text?, supersedes?}` i vraća `201 {explanationId, createdAt}`, samo vlasniku rada.

`context` je zatvoren popis (`own_notes`, `dictated`, `own_earlier_text`, `moved_within_work`, `other`); `other` traži tekst. Tijelo provjerava `parseEventExplanationBody` iz `server/domain/declaration`, a baza sve ponovno. Objašnjenje se samo dodaje: novo zamjenjuje staro samo kad ga imenuje (`supersedes`), a staro ostaje, pa nastavnik vidi trag izmjena uz događaj. Prvo objašnjenje događaja koji ga već ima i `supersedes` koji nije najnovije objašnjenje tog događaja daju 409. Dok postoji predaja koja nije povučena ni vraćena na doradu, ništa se ne dodaje ni ne zamjenjuje: isti 409 `conflict` (R-4, migracija `20261231120000`); nakon povlačenja ili vraćanja opet je dopušteno, do sljedeće predaje. Čitanje se ne mijenja. Bez presude: objašnjenje ne mijenja događaj, procesni sažetak ni potvrdu.

Kolačić određuje sesiju (401); POST prolazi sloj `mutation-request` (origin, Sec-Fetch-Site, tijelo do 4 KiB). Čitatelj rada koji nije vlasnik na POST dobiva 403; tuđi, nepostojeći ili neispravan rad je isti 404 (C-23). Neispravan unos je 422. Podaci idu samo kroz `server/database/event-explanations`.

## Bilješka uz znak (ZNAK-BILJESKA-IZVOZ-SRV)

Iste rute nose i bilješku uz znak „Dio dodan odjednom” (`eventId` oblika `paste-sign/<id bloka>`). Bilješka bez teksta, bez vidljivog slova ili znamenke ili bez bloka je 422 i ne zapisuje se. Student je čita odmah, a nastavnik kolegija, nastavnik seminarske grupe i mentor tek dok postoji predaja koja nije povučena; dotad dobivaju ostatak traga, bez podatka da je nešto izostavljeno. Ugovor: [paste-sign-note-v1](../../../docs/contracts/paste-sign-note-v1.md). Test: `paste-sign-note.pg.integration.test.ts`.
