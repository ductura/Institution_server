# Privatna bilježnica Studija studenta

Priključak za rute `student.studio.*` iz ugovora [student-studio-v1](../../../docs/contracts/student-studio-v1.md) (STUDIO-UGR-S7, migracija 20261226220000). Rute dolaze zasebnim PR-om; ovdje je samo `createStudentStudio(withActor)`. Svako čitanje ili spremanje čini jednu transakciju. Funkcije u shemi `collaboration` provjeravaju je li prijavljena osoba još uvijek student tog rada (`actor_role` = `student`). Ostali, i nastavnik i mentor rada, dobivaju isti odgovor kao za nepoznat rad (`not_found`).

- Svaki student ima svoju bilježnicu po radu; u zajedničkom dokumentu tima svaki trenutačni član ima svoju.
- `get` za praznu bilježnicu vraća reviziju 0 i tekst `{}`.
- `save` prima očekivanu reviziju i JSON objekt zapisan kao tekst do 256 KiB u UTF-8, bez `data:` URL-a s base64 sadržajem (`isStudentStudioState`, isto pravilo kao `collaboration.is_student_studio_state`). Spremanje povećava reviziju čak i kad student isprazni bilježnicu. Zastarjela izmjena i promijenjen opseg rada vraćaju `conflict`.
- Brisanje podataka rada obuhvaća i bilježnicu, uz iste zabrane brisanja (pravni zastoj) kao za ostale podatke rada. Bilježnica ulazi u studentov izvoz vlastitih podataka kao dio `studioNotebooks`.

Priključak koristi samo transakciju iz roditeljskog modula baze. Ne čita sadržaj predaje i ne mijenja dokument ni njegovu povijest.
