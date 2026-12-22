# Privatna bilježnica Studija studenta

Na putanji `/api/v1/works/{documentId}/studio` student čita i mijenja svoju privatnu bilježnicu Studija za svoj rad (ugovor [student-studio-v1](../../../docs/contracts/student-studio-v1.md), STUDIO-UGR-S7). Nastavnik, mentor, kolega i administrator dobivaju 404, isto kao za nepoznat rad. Bilježnica nije dio rada: ne mijenja evidenciju, predaju, izvoz rada ni sastav podrijetla.

- `GET` vraća `revision`, `state` i `scope`, oblikom jednako kao `teacher.studio.get`. Prije prvog spremanja revizija je 0, a stanje je niz znakova `"{}"`.
- `PUT` prima iste podatke i vraća novu reviziju. Stanje je JSON objekt zapisan kao niz znakova do 256 KiB u UTF-8, bez `data:` URL-a s base64 sadržajem (422).
- Ako se promijeni prijavljeni račun ili druga kartica spremi novu reviziju, poslužitelj vraća 409. Promijenjen račun na tuđem radu i dalje daje 404.
- Bilježnica ostaje upisiva i nakon predaje rada, dok je student u odnosu prema radu (S-5).
