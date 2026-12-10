# HTTP rute tjednog plana kolegija

Tjedni plan nastave: po tjednima (1 do 60) nastavnik unosi naslov, prvi dan, bilješku, prezentacije i literaturu (datoteke ili https poveznice) te veže zadatke kolegija za tjedni seminar. Migracija `20261221940000`, adapter u `server/database/course-weekly-plan`.

## Rute

- `GET /api/v1/teacher/courses/{courseId}/weekly-plan`: plan za nositelja i cijeli nastavnički tim kolegija (i nastavnika samo seminarske grupe).
- `PUT /api/v1/teacher/courses/{courseId}/weekly-plan/weeks/{weekNumber}`: zamjenjuje cijeli tjedan (naslov, prvi dan, bilješka, zadaci); idempotentno.
- `POST /api/v1/teacher/courses/{courseId}/weekly-plan/weeks/{weekNumber}/materials`: dodaje datoteku ili poveznicu (JSON, datoteka kao `fileBase64`).
- `DELETE /api/v1/teacher/courses/{courseId}/weekly-plan/materials/{materialId}`: uklanja materijal.
- `GET /api/v1/student/courses/{courseId}/weekly-plan`: plan za studenta otvorenog člana kolegija.
- `GET /api/v1/courses/{courseId}/weekly-plan/materials/{materialId}`: preuzimanje spremljene datoteke.

Sve pisane rute odgovaraju cijelim planom.

## Tko smije (C-23)

Pristup nastaje iz odnosa, ne iz uloge, a odlučuje ga baza.

- Pisanje (PUT tjedna, POST i DELETE materijala) smiju samo nositelj kolegija ili nastavnik samog kolegija (`institution.course_rules_role`). Svi ostali iz ustanove, i student kolegija i nastavnik samo seminarske grupe, dobivaju 403.
- Čitanje plana i preuzimanje datoteka imaju jedno pravilo (`institution.course_page_relation`). Kao nastavnik čitaju nositelj i cijeli nastavnički tim, uključujući nastavnika samo seminarske grupe; kao student čita otvoreni član kolegija.
- Svaka strana čitanja ima svoju rutu: nastavnik na studentskoj i student na nastavničkoj ruti za čitanje dobivaju 404, kao i svatko bez odnosa, kolegij druge ustanove, nepoznat ili neispravan id.
- Neispravan broj tjedna (izvan 1 do 60) je 404. GET s druge stranice (`sec-fetch-site`) je 403.

## Datoteke

- Dopušteni su PDF, PPTX i DOCX. Vrstu server prepoznaje iz imena i iz bajtova, koji se moraju slagati: PDF počinje s `%PDF-`, a PPTX i DOCX su ZIP paketi s `[Content_Types].xml` i mapom `ppt/` odnosno `word/`. Ostalo, i neslaganje imena i sadržaja, je 422 prije pohrane.
- Najviše 10 MiB po datoteci (veće je 413), 30 materijala po tjednu i 300 MiB datoteka po kolegiju (granice drži baza, prekoračenje je 422).
- Datoteka i poveznica ne idu zajedno: ili `fileName` i `fileBase64`, ili `url`.
- Preuzimanje provjerava duljinu i SHA-256 bajtova prema zapisu (neslaganje je 503) i šalje `content-type` datoteke, `content-disposition: attachment`, `cache-control: private, no-store` i `x-content-type-options: nosniff`.

## Pohrana

Datoteke koriste isti spremnik kao privici (`server/http/attachments/storage.ts`): lokalno `.local/attachments` (`NODE_ENV` `development` ili `test`), inače apsolutna putanja iz `DUCTURA_ATTACHMENT_DIRECTORY`. Datoteka se sprema tek nakon što je baza prihvatila redak i prije potvrde transakcije, pa pogreška pohrane poništava redak. Uklonjeni materijali ostaju u bazi kao reci (nisu u planu i ne mogu se preuzeti); datoteka u pohrani se ne briše.

`server/server.ts` montira svih šest ruta preko `createCourseWeeklyPlanRoutesFor`. Testovi: `course-weekly-plan.integration.test.ts` (stvarni router, lažni port, spremnik u memoriji), `file-type.test.ts` i `server/database/course-weekly-plan/course-weekly-plan.test.ts`.
