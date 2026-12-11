# HTTP za gradivo svih kolegija studenta

`GET /api/v1/student/materials` (`student.materials.list.get`, SRV-STU-GRADIVO-SVE, Ductus#2071; prijedlog Design Studija 11. 12. 2026. za STU-PRETRAGA): student jednim čitanjem dobiva sve materijale (prezentacije i literaturu, datoteke i poveznice) iz tjednih planova kolegija u koje je otvoreno upisan, da ih pretraga nađe bez otvaranja svakog kolegija. Odgovor je `{courses: [{courseId, materials: [{materialId, kind, title, url}]}]}`.

- Kolegiji su redom kao u `student.enrollments.get` (naziv, hrvatsko razvrstavanje, pa id), i oni bez materijala. Materijali su redom po broju tjedna, pa kako ih plan redom navodi (najstariji prvi, pa id); uklonjeni se ne navode.
- `url` poveznice je nastavnikova `https` adresa; `url` datoteke je putanja na istoj adresi koja je preuzima (`GET /api/v1/courses/{courseId}/weekly-plan/materials/{materialId}`, `course.weekly-plan-material.get`), pa preuzimanje prolazi istu provjeru odnosa.
- Pristup nastaje samo iz odnosa (C-23), bez nove migracije i bez šire politike: čitanje je `institution.student_enrollments()` spojen s `institution.course_weekly_plan(course)`, obje postojeće funkcije dodijeljene `ductus_app`. Kolegij koji pozivatelj samo predaje, tuđi kolegij i kolegij druge ustanove nikad nisu na popisu.
- Svaki redak mora imati odnos `student`; drugi odnos, redak drugog oblika, kolegij ili materijal dvaput daju 503, nikad kraći popis. Zahtjev s druge stranice je 403, bez sesije 401. Prazan popis je 200.
