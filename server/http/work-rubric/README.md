# server/http/work-rubric

Rute `GET /api/v1/teacher/works/{documentId}/rubric` i `PUT .../rubric/{criterionId}` (SRV-V17-RUBRIC-LEVEL, Ductus#2055). Nastavnikova oznaka razine po kriteriju rubrike zadatka na radu: čita je i piše samo nastavnik rada koji ju je upisao.

- `GET` vraća `{rubricVersion, marks: [{criterionId, level, note}]}` za zadnju verziju rubrike, redom kriterija; neupisano je `null`. Bez rubrike je verzija 0 i zadanih šest kriterija.
- `PUT` prima `{level, note}` i zamjenjuje oba: `null` za oba briše oznaku. Razina je 0, 1 ili 2, bez bodova. Vraća spremljenu oznaku.
- Student, drugi nastavnik, nepoznat rad i kriterij izvan zadnje verzije dobivaju isti 404; nevaljana sesija 401; nevaljano tijelo 422.
- Oznake nema ni u jednom studentskom odgovoru ni izvozu; to čuvaju pgTAP (nema grantova za studenta) i integracijski test.
- Čitanje i pisanje ne dira dokument, hash lanac ni dnevnik pristupa.

## Oznaka i ocjena vezane uz predaju (ARH-C1)

- `PUT /api/v1/teacher/works/{documentId}/rubric/{criterionId}/submission` (`teacher.work-rubric-mark-for-submission.put`): tijelo `{level, note, expectedSubmissionId}`, odgovor isti kao na ruti oznake. Nova je ruta jer postojeća oznaka nema 409, a novi odgovor na staroj ruti bio bi lomljiva promjena. Stara ruta radi kao prije.
- `PUT .../rubric/{criterionId}/draft` (`teacher.work-rubric-mark-for-draft.put`): tijelo `{level, note}`, za rad koji je nastavnik vidio bez predaje. Ako je rad u međuvremenu predan ili je predaja zatražena, odgovor je 409 i ništa se ne upisuje.
- `POST .../assessment-publication` prima neobavezni `expectedSubmissionId`, a `POST .../assessment-publications` neobavezni `expectedSubmissionIds` (jedan za svaki rad, istim redom; `null`: bez predaje). Druga predaja daje 409; u skupnoj objavi jedna razlika odbija cijeli poziv.
- Isti `POST .../assessment-publication` prima i neobavezni `expectedPublicationId`: id zadnje objave koju je nastavnik vidio (`null`: nije bilo nijedne). Druga zadnja objava daje 409 i ništa se ne upisuje; uspoređuje se samo kad bi nastala nova objava. Zato stara ocjena ne može prekriti noviju ni bez ključa.
- Prima i neobavezni `requestKey` (UUID, jedan po pritisku gumba; [server/database/README.md](../../database/README.md), „Ključ zahtjeva”). Ponovljen zahtjev vraća objavu nastalu prvi put i ne objavljuje je ponovno ni kad je u međuvremenu objavljena novija ocjena. Isti ključ s drugim sadržajem daje 409.
- `PUT /api/v1/teacher/works/{documentId}/grade` prima neobvezno `expectedSubmissionId`; bez njega radi kao prije.
- Isti `PUT .../grade` prima i `expectedNoSubmission: true`: nastavnik je vidio rad bez predaje. Ocjena se upisuje samo predanom radu, pa je odgovor uvijek 409. Oba polja zajedno daju 422.
- Isti `PUT .../grade` prima i `rubricVersion` (OC-7): inačicu rubrike koju je nastavnik vidio. Ako više ne vrijedi, odgovor je 409. Unosi u oba čitanja nose `rubricVersion` (`null`: nije zabilježeno) i `justificationRubricVersion`; student ih vidi samo uz objavljenu ocjenu. Sadržaj stare inačice ova ruta ne vraća.
- `PUT .../rubric/{criterionId}/passages/submission` (`teacher.work-rubric-passages-for-submission.put`) i `PUT .../rubric/{criterionId}/examples/submission` (`teacher.work-rubric-examples-for-submission.put`): tijelo stare rute i obavezni `expectedSubmissionId` (`null`: rad bez predaje). Stare rute nemaju 409 i rade kao prije.
- `PUT .../rubric/{criterionId}/passages/submission/version` (`teacher.work-rubric-passages-for-version.put`, OC-50) uz `passages` zahtijeva `expectedSubmissionId` i `expectedRubricVersion`. Verziju uzeti iz `teacher.work-rubric-aids.get`, uključujući 0 za zadanu rubriku. Provjera predaje drži red zadatka do kraja transakcije pa se nakon provjere rubrike i prije upisa ne može objaviti nova verzija. Promjena predaje ili rubrike daje 409 bez upisa čak i ako kriterij ima isti identifikator. Ponovno učitati odabir prije novog pokušaja.
- `PUT .../rubric-publication` prima neobavezni `expectedSubmissionId` (`null`: bez predaje); razlika daje 409.
- `expectedSubmissionId` je id predaje koju je nastavnik vidio. Ako rad ima noviju predaju, ili je predaja povučena ili vraćena na doradu, odgovor je 409 i ništa se ne upisuje. Prvo se provjerava odnos (403 za ocjenu, 404 za oznaku), pa osoba bez pristupa ne saznaje je li id točan.
- Obje rute primaju neobvezni `requestKey` (UUID): jedan po pritisku gumba, isti pri ponovnom slanju istog zahtjeva. Isti ključ i sadržaj ne upisuje ništa novo; ocjena vraća trenutačnu ocjenu i povijest, a oznaka oznaku koja je sada spremljena (404 ako kriterija više nema u rubrici). Isti ključ s drugim sadržajem je 409. Vrijedi 24 sata, za taj račun i tu radnju.
- Stara ruta oznake (`…/rubric/{criterionId}`) ne prima `requestKey`, iz istog razloga: nema 409. Web koji šalje ključ za oznaku zove rutu `/submission`.

## Objava razina i obrazloženja za ocjenjivani rad (NF-N-OBRAZ-SRV)

- `POST /api/v1/teacher/works/{documentId}/assessment-publication` (`teacher.assessment-publication.post`): nastavnik predanog rada redovnog (ne probnog) zadatka objavljuje odabrane razine po kriteriju i obrazloženje, `{rubricVersion, selectedLevels, feedback}`. Isti sadržaj ponovno ne dodaje ništa; drukčiji sadržaj je ispravak koji u `replaces` upućuje na prethodnu objavu, a ona ostaje nepromijenjena.
- `POST /api/v1/teacher/assignments/{assignmentId}/assessment-publications` (`teacher.assessment-publications.post`): objava nacrta za više radova istog zadatka odjednom, sve ili ništa. Razine nacrta su nastavnikove radne oznake te verzije rubrike, bez privatnih bilježaka (D-130); obrazloženje stiže u tijelu. Ponovljeni poziv s istim nacrtima je idempotentan (`created: false`). Prima i neobvezni `requestKey` (UUID): ponovljeni zahtjev s istim ključem ne upisuje ništa ni kad je objava u međuvremenu ispravljena, nego vraća zadnje objave tih radova (`created: false`); isti ključ s drugim sadržajem je 409. Sadržaj su i nastavnikove oznake: ako su se u međuvremenu promijenile, ponovljeni zahtjev je 409.
- `GET /api/v1/works/{documentId}/assessment-publication` (`student.assessment-publication.get`): student vlasnik čita zadnju objavu svog rada, ili `publication: null` prije prve objave.
- Rad koji nije predan i zastarjela verzija rubrike su 409; tuđi nastavnik, sumentor, administrator, student i nepoznat ili probni rad na nastavničkim rutama dobivaju isti 403, a na studentskoj ruti isti 404.
- Bez ocjene, bodova i zbroja. Objava ne dira predaju ni evidenciju; obrazloženje je nastavnikov tekst, ništa ga ne generira.

## Radna ocjena rada (NF-N-OCJENA-SRV)

- Ocjena je radna, ne službena ni konačna: službena ocjena upisuje se u ISVU (Daniel 6. 12. 2026., PG-10). Svaki odgovor nosi `official: false`.
- `GET /api/v1/teacher/works/{documentId}/grade` (`teacher.work-grade.get`): nastavnik rada čita `{official, current, shown, history}`; `history` su svi unosi od najstarijeg, svaki s `grade`, `previousGrade`, `reason`, `published`, `justificationId`, `authorId` i `recordedAt`.
- `PUT` iste putanje (`teacher.work-grade.put`), tijelo `{grade, reason, publish}`: vrijednost je ocjena s ljestvice kolegija (pravila polaganja, `gradeScale`), a dok je kolegij nema, „1” do „5”. Promjena vrijednosti traži razlog. `publish: true` pokazuje ocjenu studentu i traži objavljeno obrazloženje (`teacher.assessment-publication.post`), inače 409. Isti zahtjev ponovno ne dodaje ništa.
- `GET /api/v1/works/{documentId}/grade` (`student.work-grade.get`): student vlasnik čita samo objavljene unose, `{official, grade, history}`; prije prve objave `grade: null`. Nacrt i autor se ne vide.
- `GET /api/v1/teacher/courses/{courseId}/work-grades` (`teacher.course-work-grades.get`, SRV-OCJENE-KOLEGIJ-POPIS): popis već upisanih radnih ocjena kolegija, `{official: false, grades, anonymousAssignmentIds}`, za ISVU ekran i preuzimanje. Jedan redak po ocijenjenom radu, sa zadnjim unosom i oznakom `published`; redoslijed je po prezimenu i imenu, nikad po ocjeni, bez zbroja i prosjeka. Nastavnik kolegija čita cijeli kolegij, nastavnik seminarske grupe samo svoje grupe (`assignmentTitle: null`). Zadatak koji se ocjenjuje anonimno nema redaka do otkrivanja imena, a njegov id je u `anonymousAssignmentIds`. Svi ostali, nepoznat i neispravan kolegij čitaju isti 404. Ruta samo čita i ništa ne šalje u ISVU.
- Rad koji nije predan je 409; tuđi nastavnik, sumentor, administrator, student i nepoznat ili probni rad dobivaju isti 403 na pisanju i isti 404 na čitanju. Administrator ne vidi vrijednost.
- Ocjena se nikad ne računa iz rubrike, razina ni evidencije; nema zbroja, prosjeka, rangiranja ni sankcije.

Pomoćna sredstva nastavnika uz kriterij (STUDIO-07-SRV, `aid.ts`): `GET /api/v1/teacher/works/{documentId}/rubric-aids` te `PUT .../rubric/{criterionId}/passages` i `.../examples`. Povezani odlomci (funkcije 11 i 12 Studija) i obrazloženi primjeri (19) privatni su za autora; student, drugi nastavnik, nepoznat rad i nepoznat kriterij čitaju isti 404. Ulaz izvan ugovora je 422 prije baze (ponovljen odlomak, tekst s kontrolnim znakom ili bidi oznakom, naslov u više redaka).
