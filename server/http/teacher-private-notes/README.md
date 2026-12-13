# server/http/teacher-private-notes

Rute `GET` i `PUT /api/v1/teacher/works/{documentId}/private-notes` (SRV-PREDANO-1, Ductus#2071, prijedlog LAB-EDITOR c.7667121802). Mentorove privatne bilješke uz odlomak predanog rada su radna bilješka nastavnika (D-130, PRODUCT.md §5 pravilo 5): čita ih i piše samo nastavnik rada koji ih je upisao.

- `GET` vraća `{notes: [{paragraphId, text, updatedAt}]}`, najviše 500, od najstarije promjene; bez bilježaka prazan popis.
- `PUT` prima `{paragraphId, text}` i zamjenjuje bilješku tog odlomka; `text: null` je briše. Vraća spremljenu bilješku, a nakon brisanja `text` i `updatedAt` `null`.
- Student, drugi nastavnik, nepoznat rad i neispravan ID rada dobivaju isti 404; nevaljana sesija 401; nevaljano tijelo 422 (i 501. odlomak s bilješkom).
- Bilješke nema ni u jednom studentskom odgovoru, sažetku, izvozu ni predaji. Čitanje i pisanje ne dira dokument, hash lanac ni dnevnik pristupa.
