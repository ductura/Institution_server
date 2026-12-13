# server/http/teacher-reading-progress

Rute `GET` i `PUT /api/v1/teacher/works/{documentId}/reading-progress` (SRV-PREDANO-3, Ductus#2071 c.7667121802): napredak čitanja mentora, poglavlja predanog rada koja je nastavnik označio kao pročitana. Radna je bilješka nastavnika: čita je i piše samo nastavnik rada koji ju je upisao.

- `GET` vraća `{chapters: [{nodeId, readAt}]}`, najranije prvo, zatim po čvoru; prazno dok ništa nije označeno.
- `PUT` prima `{chapters: [nodeId]}` (najviše 500, svako jednom) i zamjenjuje cijeli skup; prazan popis briše. Čvor se vraća malim slovima; isto poglavlje dvaput (i u drugoj veličini slova) je 422, nikad se tiho ne spaja.
- Student rada, drugi nastavnik, nepoznat rad i nevaljan ID dobivaju isti 404; nevaljana sesija 401; nevaljano tijelo 422.
- Nije `work.reading-place.*` (MK-9), koji je samo studentov.
- Čitanje i pisanje ne dira dokument, hash lanac ni dnevnik pristupa. To čuvaju pgTAP `356-teacher-reading-progress.sql` i test `teacher-reading-progress.integration.test.ts`.
