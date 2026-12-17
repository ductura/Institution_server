# Privatno stanje nastavničkog Studija

Na putanji `/api/v1/teacher/works/{documentId}/studio` nastavnik može čitati i mijenjati samo svoje postavke i bilješke za pojedini rad. Studenti i nastavnici bez pristupa radu dobivaju 404. Aplikacija ne mijenja sadržaj studentskog rada.

- `GET` vraća `revision`, `state` i `scope`. Prije prvog spremanja revizija je 0, a stanje je niz znakova `"{}"`.
- `PUT` prima iste podatke i vraća novu reviziju. Stanje je JSON objekt zapisan kao niz znakova do 256 KiB u UTF-8.
- Ako se u međuvremenu promijeni prijavljeni račun ili druga kartica spremi novu reviziju, poslužitelj vraća 409. Klijent treba ponovno pročitati stanje prije novog pokušaja.
