# server/http/teacher-editor

Postavlja pet ruta stanja nastavničkog editora (SRV-ED-1, Ductus#2071; LAB-EDITOR §3), koje je paket prototipa držao u pregledniku:

- `GET /api/v1/teacher/comment-bank-usage` vraća `200 {entries}`: koliko je puta upotrijebljen svaki predložak iz banke komentara („Moji komentari”) koji pozivatelj vidi, vlastiti ili dijeljen s njegovim kolegijem, najkorišteniji prvi;
- `POST /api/v1/teacher/comment-bank/{entryId}/uses` bez tijela broji jednu pozivateljevu uporabu vlastitog ili dijeljenog predloška (svatko ima svoj broj, ARH-E7) i vraća `200 {id, useCount, lastUsedAt}`;
- `GET /api/v1/works/{documentId}/revision-plans` vraća `200 {plans}`: planove dorade rada (NAST-4) sa stavkama i koracima;
- `POST` na isti put prima `{revision, items}` (1 do 30 stavki `{text, nodeId?}`); plan potvrđuje samo nastavnik rada i dobiva `201` plan;
- `POST .../revision-plans/{planId}/items/{itemId}/steps` prima `{kind, state, text?, requestKey?}` i vraća `201` korak: odgovor studenta vlasnika (`revised`, `kept`) ili odluku nastavnika (`accepted`, `returned` s razlogom). Drugi redoslijed je 409.

Kolačić određuje sesiju (401). Tuđi, nepoznati i neispravan rad, plan, stavka ili predložak su isti 404 (C-23); druga strana koja pokuša tuđi korak također. Tijelo koje ugovor odbija je 422 prije baze. Podaci idu samo kroz `server/database/teacher-editor`. Vrsta i rok dogovorenih zadataka zapisnika (NAST-5) su na postojećim rutama `work.consultation-tasks.*` (`server/http/mentorship-consultations`).

## Revision plan sources

GET with `Prefer: include-plan-sources` requests `linked: true` and the optional
`threadId` of each item. Without this preference the response keeps its original
shape. Only clients that received the flag should publish an optional `threadId`
with an instruction. It must reference a teacher comment in the same work and
paragraph at or before the plan revision. Older plans have no inferred source.

Neobvezni `requestKey` (ARH-S9b) čini ponovljeno slanje sigurnim: isti ključ i isti sadržaj vraćaju ishod prvog poziva bez novog zapisa, a isti ključ s drugim sadržajem je 422 `invalid_input`. Vrijedi za `work.revision-plans.post`. Ključ se bazi predaje malim slovima. Obrazac: [server/database/README.md](../../database/README.md), „Ključ zahtjeva”.
