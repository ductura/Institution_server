# server/http/course-rollouts

HTTP rute uvođenja Ductura predaje po kolegijima (SRV-PIL-UVODJENJE-PO-KOLEGIJIMA): `institution.course-rollouts.get`, `institution.course-rollout.put` i `institution.course-rollout.delete` nad `server/database/course-rollouts`. Administrator ustanove za svaki kolegij postavlja od kojeg dana (i do kojeg, za koji ispitni rok fakulteta) predaja ide kroz Ductura, vidi popis svih kolegija sa stanjem (nema datuma, planirano, aktivno, završeno) i briše datum. Montira ih `server/server.ts`.

Ništa se ne forsira: prije datuma kolegij radi kao dosad. Čitanje stanja za članove kolegija dolazi uz WEB-LOGIKA kao zaseban zadatak.
