# Silabus kolegija (baza)

Port `createCourseSyllabusPort` nad tablicom `institution.course_syllabus` i funkcijama `institution.read_course_syllabus`, `institution.set_course_syllabus` (migracija 20261221880000, KOL-SILABUS-SRV, Ductus#2064).

- Model: sažetak, ishodi učenja (do 30), sadržaj po jedinicama (do 60: naslov, tjedan, sati, opis), napomena o ocjenjivanju, izvor (`teacher` ručni unos; `isvu_public` rezerviran za uvoz, trenutno ga ništa ne piše), tko je unio (uloga, nikad osoba) i kada. Strukturirana pravila polaganja ostaju u `../course-passing-rules`.
- Tko smije odlučuje baza iz odnosa (C-23): student s otvorenim članstvom čita; otvoreni nositelj ili član nastavnog tima čita i piše. Drugi student, nastavnik na studentskoj ruti, tuđa ustanova i nepoznat kolegij su `not_found`; ostali iz ustanove na nastavničkoj ruti `forbidden`.
- Pisanje zamjenjuje silabus odjednom i idempotentno je; prazan silabus ga briše. Baza provjerava ograničenja (ZD422 je `invalid_input`).
