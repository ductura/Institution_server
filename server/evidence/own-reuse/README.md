# server/evidence/own-reuse

Mjesta na kojima rad ponavlja vlastiti ranije predani rad istog studenta (ED-NOV-05-SRV).

`readOwnReuse(deps, current, earlier)` prima dva zapisa koje je `server/database/own-reuse` već dopustio, svaki tekst obnavlja iz njegovih provjerenih segmenata (`readRecordTexts` iz `../compare`) i vraća mjesta iz `findOwnReuse`.

- Odgovor su samo mjesta: blok, `blockId` i odmaci u tekstu bloka (kao u `work.compare.get`) te riječi iz trenutnog rada. Udio, broj ni ocjena sličnosti ne računaju se.
- Uspoređuje se predana revizija; rad koji nije predan uspoređuje se do zadnje spremljene promjene.
- Granice su one iz `../compare` (segmenti, pročitani bajtovi, blokovi) i broj riječi iz `server/domain/own-reuse`; iznad njih je `too_large`.
- Rad bez ijednog segmenta nema mjesta.

Zove ga `server/http/own-reuse`. Ništa ne piše.
