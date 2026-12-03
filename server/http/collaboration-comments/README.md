# server/http/collaboration-comments

Postavlja rutu `POST /api/v1/comments/{action}`. Kolačić određuje sesiju, a postojeće funkcije baze provjeravaju odnos prema radu i ovlasti za pojedinu radnju.

Pri stvaranju komentara uz tekst koristi spremljeni prikaz rada (predanu reviziju ako postoji). Opći komentar ima `anchor: null` i ne treba tekst rada. Rukovatelj čita i upisuje samo zajedničke niti komentara, odvojene od dokumenta, zapisa procesa i privatnih bilježaka.

Nit komentara veže se uz reviziju rada (INT-15-SRV): `create` prima `revision` (cijeli broj od 1). Nastavnik je mora navesti, student vlasnik rada smije. Funkcija `collaboration.create_revision_comment` provjerava odnos prema radu prije revizije, pa netko izvan rada dobiva isti odgovor kao za nepostojeći rad. Revizija mora postojati, a nastavnik smije komentirati svaku reviziju do najnovije predane (prije predaje do trenutačne), ne samo zadnju. Inače je odgovor 422. Odgovor na komentar pripada niti, pa ima njezinu reviziju. `list` uz svaku stavku vraća `revision` (null za starije niti). Sidro komentara i dalje se provjerava prema tekstu koji nastavnik trenutačno vidi.

`list` uz svaku stavku vraća i dva izvedena polja (ED-KOM-OBAVEZNO-KRUG), bez migracije i bez novog SQL-a nad tablicama:

- `mandatory` (D43, D62): `true` kad je vrsta komentara `must`, inače `false`.
- `round` (D53): 1 + broj predaja rada s revizijom manjom od revizije niti; `null` kad nit nema reviziju ili kad čitač ne poznaje predaje rada. Predaje dolaze iz postojećih funkcija: nastavnik `app.teacher_work_get` pa `app.teacher_submission_history`, student vlasnik `app.student_workspace`, a za mentorirani rad (kad ga ondje nema) `app.student_mentored_workspace`, pa `app.my_submission_history`. Predaja se broji jednom po reviziji i kad je kasnije povučena (redak `withdrawal` ima istu reviziju; predana je bila), kao u `comment-delay`. Redak koji nije predaja ni povlačenje, ili revizija ispod 1, daje 503. Čitanje ne ulazi u dnevnik pristupa. Ako nijedna nit nema reviziju, predaje se ne čitaju.

Pristup je isti kao prije: popis niti odlučuje `collaboration.list_comments`; tuđi rad čitaču nije poznat, pa je `round` tada `null`, a ne greška.
