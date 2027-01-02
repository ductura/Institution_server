# server/database/work-rubric

Priključak baze za nastavnikovu oznaku razine po kriteriju rubrike zadatka na radu (SRV-V17-RUBRIC-LEVEL): `collaboration.list_work_rubric` i `save_work_rubric_mark`. Svaki poziv je jedna `withActor` transakcija nad jednim RPC-om.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

- Čita i piše samo nastavnik rada koji je autor; student, drugi nastavnik, nepoznat rad i kriterij izvan zadnje verzije rubrike dobivaju isti `not_found`.
- Oznaka je razina 0, 1 ili 2 (položaj razine u kriteriju) ili `null`, uz kratku bilješku; iz nje se ovdje ništa ne računa. Zbroj bodova koji nastavnik uključi za zadatak čita `../points-rule` (OC-9).
- Oznaka je vezana uz verziju rubrike; dok nastavnik nije postavio rubriku, verzija je 0 i kriteriji su zadanih šest.
- Odgovor je zatvoren status, nikad poruka ni SQLSTATE baze. Redak neočekivanog oblika je `unavailable`.

Objava razina i obrazloženja za ocjenjivani rad (NF-N-OBRAZ-SRV, `assessment.ts`): `collaboration.publish_assessment`, `publish_assessment_drafts` i `read_assessment_publication` (migracija `20261222020000`). Tablica `collaboration.assessment_publication` se samo dopunjuje; ispravak je novi redak s `replaces_id`. ZD403 je `forbidden`, ZD409 `conflict` (rad nije predan ili verzija rubrike nije trenutna), ZD422 `invalid`.

Radna ocjena rada (NF-N-OCJENA-SRV, `grade.ts`): `collaboration.put_work_grade`, `read_work_grade_history` i `read_work_grade` (migracija `20261222040000`). Tablica `collaboration.work_grade` se samo dopunjuje; svaka promjena je novi redak s `replaces_id`, autorom, vremenom, starom i novom vrijednošću i razlogom. Ocjena nije službena (ISVU), pa odgovor nosi `official: false`. ZD403 je `forbidden`, ZD409 `conflict` (rad nije predan, nema objavljenog obrazloženja, povijest je puna), ZD422 `invalid` (vrijednost izvan ljestvice kolegija, promjena bez razloga). Rok čuvanja: klasa 16 (predani rad), čeka D-30; s radom ga briše `collaboration.purge_orphan_work_data`.

Ocjena i oznaka vezane uz predaju (ARH-C1, `grade.ts` i `index.ts`): `collaboration.put_work_grade_for_submission` i `save_work_rubric_mark_for_submission` (migracija `20261226520000`). Uz `expectedSubmissionId` baza u istoj transakciji provjeri odnos, zaključa rad, usporedi zadnju predaju i tek onda piše; druga, povučena ili vraćena predaja je ZD409 (`conflict`). Bez polja se zovu prijašnje funkcije.

Uz `requestKey` (ARH-C1) zovu se `collaboration.put_work_grade_with_key` i `save_work_rubric_mark_with_key` (migracija `20261227380000`), po obrascu iz [server/database/README.md](../README.md), „Ključ zahtjeva”. Kod ocjene je očekivana predaja i dalje neobvezna. Ponovljen zahtjev ne upisuje ništa ni kad je u međuvremenu upisana novija ocjena ili oznaka; odgovor nosi ono što je sada spremljeno.

Inačica rubrike uz ocjenu (OC-7, migracija `20261227730000`): `work_grade.rubric_version` je inačica po kojoj je ocjena dana; 0 su zadani kriteriji, a `NULL` znači da nije zabilježena (ocjene od prije migracije, nikad se ne dopunjuju). Uz `rubricVersion` zove se `collaboration.put_work_grade_for_rubric`: inačica koja ne vrijedi je ZD409, a ista ocjena po novoj inačici novi je redak bez obveznog razloga. Bez polja nova vrijednost bilježi inačicu koja vrijedi, a već upisana zadržava svoju, i kad se objavi.

Objava ocjene (`assessment.ts`, migracija `20261227399800`): uz `expectedPublicationId` zove se `collaboration.publish_assessment_expecting`, a uz `requestKey` `collaboration.publish_assessment_with_key`. Obje pod istom bravom usporede predaju i zadnju objavu; razlika je ZD409 (`conflict`). Zastavica uz id razlikuje izostavljeno polje od `null`. Ponovljen ključ vraća prvu objavu.

Obrazloženje po kriteriju (OC-8, OC-133, migracija `20270102010000`): uz `criterionExplanations` ili `unassessedConfirmed` zove se `collaboration.publish_assessment_explained`. Stupac `criterion_explanations` nosi tekst po kriteriju i oznaku da kriterij nije primjenjiv; takav kriterij nema razinu i uvijek ima razlog. Kriterij bez razine i bez te oznake nije ocijenjen i nikad se ne čita kao najniža razina; uz `unassessedConfirmed: false` takva je objava ZD422 dok je nastavnik ne potvrdi. Objava bez tih polja, i skupna, ispravak je bez obrazloženja po kriteriju.

Popis radnih ocjena kolegija (SRV-OCJENE-KOLEGIJ-POPIS, `course-grades.ts`): radovi dolaze iz `app.assignment_work_activity`, a zadnja ocjena svakog iz `collaboration.read_work_grade_history`, pa ne daje nijedno novo pravo i nema migracije. Popis je jedna transakcija, a ocjene se čitaju u serijama od najviše 100 radova jednog zadatka, svaka u svojoj transakciji, jer čitanje povijesti zaključava redak zadatka. Odbijena serija ili ocjena koje više nema čini cijelo čitanje `unavailable`, nikad djelomičan popis.

Pomoćna sredstva nastavnika uz kriterij rada (STUDIO-07-SRV, `aid.ts`): `collaboration.list_work_rubric_aid` i `save_work_rubric_aid` (migracija `20261224020000`). Uz svaki kriterij zadnje verzije rubrike nastavnik čuva povezane odlomke (do 20 id-ova blokova) i do 8 obrazloženih primjera `{kind, title, text, why}`; zamjena jednog popisa ne dira drugi, a redak bez ijednog popisa se briše. Vidi i čita samo nastavnik rada koji je autor; student, drugi nastavnik, nepoznat rad i kriterij izvan zadnje verzije dobivaju isti `not_found`. Iz toga se ništa ne računa i ništa ne ide studentu; s radom ih briše `collaboration.purge_orphan_work_data`.

ARH-C1: spremanje odlomaka i primjera kriterija i objava rubrike vježbe primaju neobavezni zadnji argument, id predaje koju je nastavnik vidio (`null`: bez predaje); ocjena ga prima u ulazu. Druga predaja daje `conflict` i ništa se ne upisuje. Pravila su u [shown-submission](../shown-submission/README.md).
