# Timovi na zadatku i doprinos v1

**Status: PRIJEDLOG ugovora (samo ugovor, bez baze i ruta).** SRV-V19-GRUPA-UGOVOR `v19-grupa-ugovor`, `Risk: standard`. Izvor: `docs/nalazi/val19-razlika.md` §5 zadatak 6 (WEB #642), nalog na Ductus#2055 (c.7147669559). Baza dolazi u SRV-V19-GRUPA-BAZA, rukovatelji u SRV-V19-GRUPA-RUTE; do tada rute postoje samo u ugovoru i rade nad lažnim serverom (nisu na popisu `CONTRACT_ONLY`).

Ugovor određuje timove studenata na zadatku (postavka nastavnika, osnivanje, pridruživanje, napuštanje, dodavanje i uklanjanje člana) i prikaz doprinosa iz zabilježenih događaja (Ustav C-6 (a), napomena P-B). Tim radi u odvojenim dijelovima ili u zajedničkom dokumentu (odjeljak „Zajednički dokument”).

## Što ugovor ne odlučuje

- **Postotak po članu** (OP-V19-2). Do odluke vlasnika `contribution` nosi samo brojeve znakova (točaka koda) po vrsti podrijetla. Ako vlasnik odobri postotak, dodaje se polje `percent` bez promjene poretka.
- **Ocjena**, **rangiranje**, **automatske sankcije** (nema praga, boje, oznake „visoko” i „nisko”) i **obavijesti** (vrste obavijesti su zatvoren skup).
- **Pravila baze** (RLS): ugovor samo izjavljuje pristup, odlučuje baza.
- **Stvarni studenti.** Sve što dira rad i podrijetlo ide samo u demu s izmišljenim podacima do pravnog mišljenja i DPIA (OP-V19-4).

## Rute

| Id                                        | Metoda i putanja                                                             | Pristup            |
| ----------------------------------------- | ---------------------------------------------------------------------------- | ------------------ |
| `institution.assignment-team-setting.put` | `PUT /api/v1/institution/assignments/{assignmentId}/team-setting`            | `course_teacher`   |
| `institution.assignment-team-setting.get` | `GET` isti put                                                               | `course_teacher`   |
| `student.work-team.get`                   | `GET /api/v1/student/assignments/{assignmentId}/team`                        | `student_enrolled` |
| `student.work-team.post`                  | `POST` isti put                                                              | `student_enrolled` |
| `teacher.work-teams.get`                  | `GET /api/v1/teacher/assignments/{assignmentId}/teams`                       | `course_teacher`   |
| `teacher.work-teams.post`                 | `POST` isti put                                                              | `course_teacher`   |
| `teacher.work-teams-second.post`          | `POST /api/v1/teacher/assignments/{assignmentId}/teams-v2`                   | `course_teacher`   |
| `teacher.work-team-member.post`           | `POST /api/v1/teacher/assignments/{assignmentId}/teams/{teamId}/members`     | `course_teacher`   |
| `student.work-team-contribution.get`      | `GET /api/v1/student/assignments/{assignmentId}/team/contribution`           | `student_enrolled` |
| `teacher.work-team-contribution.get`      | `GET /api/v1/teacher/assignments/{assignmentId}/teams/{teamId}/contribution` | `course_teacher`   |
| `student.work-team-document.get`          | `GET /api/v1/student/assignments/{assignmentId}/team/document`               | `student_enrolled` |
| `teacher.work-team-document.get`          | `GET /api/v1/teacher/assignments/{assignmentId}/teams/{teamId}/document`     | `course_teacher`   |
| `evidence.team-changes.post`              | `POST /api/v1/evidence/team-changes`                                         | sadašnji član tima |

### Postavka

`{enabled, minSize (2–6), maxSize (2–6), formation: "student_choice" | "teacher_assigned"}`. Svaki poziv dodaje verziju, vrijedi zadnja. `minSize` ne smije biti veći od `maxSize` (422 `invalid_input`). Postavka koja bi ostavila postojeći tim iznad `maxSize` je 409 `conflict`. Zadatak bez postavke čita se kao `{enabled: false, minSize: 2, maxSize: 6, formation: "student_choice", documentMode: "separate_parts"}`.

`documentMode` (NF-S-TIM-DOK-SRV-1) je `"separate_parts"` (svaki član piše svoj dio, kao dosad) ili `"shared_document"` (tim piše jedan zajednički dokument). U odgovoru je uvijek; u tijelu `put` nije obavezan, a izostavljen zadržava način koji vrijedi. Zadano je `separate_parts`, pa postojeći zadaci ostaju isti. Promjena načina nakon što je ijedan student prvi put potvrdio obavijest zadatka je 409 `conflict` (pravilo 14); ista vrijednost prolazi. Rad zajedničkog dokumenta pripada timu: pišu samo sadašnji članovi, a izlazak iz tima oduzima pravo pisanja, dok ranije promjene ostaju pripisane autoru. Zapisi promjena čitaju se i pišu samo kroz RPC baze; evidenciju i zapis dokumenta daje NF-S-TIM-DOK-SRV-2 (odjeljak „Zajednički dokument”).

### Student

`student.work-team.get` vraća uniju po `state`:

- `disabled`: zadatak nema timove;
- `none`: student nije u timu; nosi `formation` i `openTeams` (`[{teamId, memberCount}]`, samo timovi sa slobodnim mjestom kad studenti sami biraju, inače prazno). **Bez imena**: student vidi imena samo članova vlastitog tima;
- `member`: `team: {teamId, members:[{givenName, familyName}]}`, članovi abecedno po prezimenu pa imenu.

Stanja `none` i `member` nose i `documentMode`. Kad je `shared_document`, nose i `documentNotice: "shared_document_members_see_changes"`: prije rada student mora znati da se rad piše u zajedničkom dokumentu i da članovi vide promjene jedni drugih (PRODUCT §5, pravilo 6).

`student.work-team.post` tijelo je `{action: "create"}`, `{action: "join", teamId}` ili `{action: "leave"}`; odgovor je stanje nakon radnje, kao `get`. 409 `conflict`: tim iznad `maxSize`, drugi tim na istom zadatku, `create` ili `join` dok timove oblikuje nastavnik ili su timovi isključeni, `leave` bez tima i `leave` nakon što je student predao svoj dio. `leave` je dopušten uz oba načina oblikovanja (tim koji je složio nastavnik student smije napustiti, a ponovno ga dodaje samo nastavnik). Tuđi, nepoznat i još prazan tim je 404 (student otvoren tim vidi tek kad u njemu netko jest). Tim se nikad ne briše.

### Nastavnik

`teacher.work-teams.get` vraća `{teams:[{teamId, members:[{studentId, givenName, familyName, workState}]}], unassigned:[{studentId, givenName, familyName}]}`. Članovi i nedodijeljeni studenti idu po prezimenu, imenu pa `studentId`; timovi po prvom članu pa `teamId`. `workState` je činjenica: `not_started`, `in_progress` ili `submitted`. Popis traži isti odnos kao izmjena tima (niže): tim i nedodijeljeni student do čijih radova nastavnik nema odnos nisu na popisu.

`teacher.work-teams-second.post` (ARH-S9b) radi isto, uz obavezno tijelo `{requestKey}` (UUID). Tim se ne može obrisati, pa dvostruk zahtjev na staroj ruti, koja nema tijelo i ne može dobiti ključ, ostavlja dva tima. Isti ključ 24 sata vraća isti `teamId` i ne stvara tim, i kad su timovi u međuvremenu isključeni; isti ključ s drugim zadatkom je 409 `conflict`. Klijent koristi ovu rutu; stara ostaje zbog starijih klijenata.

`teacher.work-teams.post` stvara prazan tim (201 `{teamId}`); bez te rute `teacher_assigned` ne bi bio upotrebljiv (vidi Pretpostavke). Uz isključene timove 409 `conflict`. `teacher.work-team-member.post` tijelo `{studentId, action: "add" | "remove"}`, odgovor `{updated: true}`. 409 `conflict`: student je već u timu, tim iznad `maxSize`, timovi isključeni, uklanjanje studenta koji je predao svoj dio. Student koji nije upisan na kolegij, tim drugog zadatka i nepoznat id je 404. Izmjena tima traži isti odnos kao čitanje radova tima: rada svakog sadašnjeg člana i zajedničkog dokumenta, a za `add` i rada studenta koji se dodaje; inače 404 `not_found`. Odnos se utvrđuje u trenutku upisa.

## Doprinos

Isto tijelo za studenta i nastavnika (bajt-jednako, student vidi isto što nastavnik; pravilo 5). Unija po `state`:

- `disabled`, `none` (nema tima), `pending` (dio nekog člana još nije izračunat), `failed` (izračun nije uspio; nikad s razlogom);
- `ready`: `{members:[{givenName, familyName, categories:[{category, codePoints}], totalCodePoints}], notice: "not_authorship_evidence"}`.

`categories` ima točno pet zapisa u stalnom redu iz `provenance-share-v1.md` §1.2: `written`, `ai_transferred`, `pasted`, `imported`, `unattributed`. Članovi su uvijek abecedno, **nikad po iznosu**. Nema polja `share`, ranga, usporedbe, prosjeka, praga ni boje. Napomena je obvezno polje (P-B). Polje ne nosi nijedna druga ruta (popisi, izvoz, paket, obavijesti); to provjerava `server/contracts/work-team.test.ts` nad ugovorom, a nad rukovateljima SRV-V19-GRUPA-RUTE.

## Zajednički dokument (NF-S-TIM-DOK-SRV-2)

Tim sa zajedničkim dokumentom piše **jedan lanac evidencije po radu**. To je vlastiti rad člana koji ga je izričito započeo (nositelj). Nova ruta za pisanje ne postoji:

- **Otvaranje i pisanje.** Član otvara dokument rutom `evidence.open.post`, a piše rutom `evidence.commit.post`, kao svaki rad. Svaki sadašnji član dobiva isti `documentId`. Dokument tima nastaje samo izričitim početkom (`start: true`): rad člana koji ga prvi započne postaje dokument tima. Dok ga nitko nije započeo, otvaranje bez `start` je `409 not_started` i ništa ne mijenja, i kad član već ima vlastiti rad. `workState` u `student.my-assignments.get` i `student.assignment-work.get` tada je za svoj nepredani rad `not_started`; predan i vraćen rad zadržavaju svoje stanje. Ostali članovi ne dobivaju zaseban rad.
- **Autor.** Lanac zadržava jednog principala, nositelja, u svakom retku i svakoj potpisanoj potvrdi (`principalId`). Zato rekonstrukcija rada, izvoz i provjera bez mreže ostaju nepromijenjeni. Autor svakog odsječka je konkretni član čija ga je sesija poslala (pravilo 8). Baza ga upisuje pri prihvaćanju i nikad ga ne uzima od klijenta.
- **Sukobi.** Dva člana koja istodobno pišu dobivaju odgovore lanca kao i dva uređaja istog studenta: `409 stale_base` ili `chain_conflict` sa stanjem, odnosno `keep_local` uz razrješenje. Uživo dobivaju odgovor kanala: token pisanja i `conflict`, isti mehanizam kao izravne izmjene nastavnika. Poslužitelj promjene ne spaja i ne premješta: određuje redoslijed i odbija promjenu koja nije složena nad zadnjim stanjem.
- **Istodobno pisanje (D-333).** Svi sadašnji članovi smiju pisati istodobno. Kad je promjena odbijena sa `stale_base`, uređaj tog člana preuzme tuđe promjene, svoju premjesti na novo mjesto i pošalje ponovno. To se gradi zadacima IP-3 do IP-19 iz plana [ISTODOBNO-PISANJE.md](https://github.com/ductura/.github/blob/main/docs/plan/reprodukcija-i-editor/ISTODOBNO-PISANJE.md). Dok IP-8 nije uključen, web sukob u timskom radu i dalje pokazuje članu. Odgovori ovog ugovora ostaju isti.
- **Stari vlastiti rad.** Sadašnji član ne piše ni u jedan drugi rad zadatka, uključujući vlastiti rad započet prije ulaska u tim (commit je `404 not_found`). Jedan lanac je dokument tima. Rad za koji je predaja ikad zatražena, i kad je kasnije povučena, ostaje samo autorov i ne postaje dokument tima: početak s njim je `409 not_accepting` (na `student-work.start.post` `409 conflict`). Dokument tada započinje drugi član, a ovaj ga potom otvara kao i ostali.
- **Bivši član.** Član koji izađe iz tima, uključujući nositelja, više ne otvara, ne čita i ne šalje ništa od dokumenta. Commit mu je `404 not_found`. Njegove ranije promjene ostaju pripisane njemu.
- **AI prijenos.** Zapis prijenosa iz asistenta u dokument tima pripada članu koji ga šalje: tekst se uzima iz njegova razgovora na zadatku, a zapis nosi njega, ne nositelja. Odsječak smije povezati samo zapis svog autora. Bivši član ne bilježi prijenos.
- **Stanje dijela.** Dio sadašnjeg člana je dokument tima. U `teacher.work-teams.get` `workState` zato svakog sadašnjeg člana čita iz dokumenta tima: `in_progress` čim je dokument otvoren, `submitted` dok predaja dokumenta nije povučena. To je stanje zajedničkog rada, isto za sve članove, a ne mjera tko je koliko napisao (pravilo 2). Kad je dokument predan, član više ne izlazi iz tima i nastavnik ga ne uklanja (`409 conflict`, kao za predan vlastiti dio).
- **Stanje zadatka.** `student.my-assignments.get`, `student.assignment-work.get` i `student.assignment-submissions.get` za isti zadatak daju isto stanje. Svakom sadašnjem članu to je stanje dokumenta tima: `in_progress`, `submitted` ili `returned` (na `student.assignment-work.get` vraćen je rad `in_progress`). Bivšem članu, uključujući nositelja, zadatak je `not_started` i bez predaje. Kad nastavnik isključi timove, nositelj koji je još u timu zadržava stanje dokumenta. Uz isto pravilo čita i svoju predaju: stanje, povijest te potvrdu s kodom (i PDF). Povući je ni izvesti kao prenosivi zapis tada ne može (`withdrawalAllowed` je `false`); drugi član predaju tada nema.
- **Čitanje člana.** Svaki sadašnji član zajednički dokument čita kao nositelj: raniju verziju (`work.version.get`), broj riječi i tempo pisanja te oznake povratne informacije (`feedbackUnread` je za svakog člana zaseban). Brojevi pripadaju zajedničkom dokumentu, ne osobi; tko je napisao koju verziju kaže samo `student.work-team-document.get`. Bivši član i nositelj izvan tima ne dobivaju ništa od toga (D-342). Za zajednički dokument uvjet je i upis u kolegij, za svakog člana i za nositelja; samostalni rad ostaje vlasniku i nakon ispisa.
- **Zapisi člana.** Svaki sadašnji član ima zajednički rad u svojim radovima, arhivi (`student.archive.get`), obavijesti o čuvanju i vlastitom popisu otvaranja (`student.access-log.get`), isto kao nositelj. Bivši član, uključujući nositelja, u popisu otvaranja, arhivi i izvozu svojih podataka zadržava samo zapise nastale dok je bio član, a ništa nastalo nakon odlaska. Granica je trenutak odlaska: zapis nastao točno u trenutku ulaska ili odlaska nije njegov, a otvaranje se računa samo ako je cijeli njegov prozor od pet minuta završio prije odlaska. Članstvo jednako prestaje i ispisom iz kolegija te, za sve osim nositelja, isključivanjem timova na zadatku; nositelj koji je i dalje u timu i kolegiju zadržava rad i dok su timovi isključeni. Ponovni upis u kolegij i ponovno uključivanje timova vrijede kao povratak. Povratkom u tim opet ima sve zapise, i one iz razdoblja u kojem nije bio član. Za predaju odlučuje članstvo zapisano na njoj, a predaja bez tog zapisa ostaje onome tko ju je predao. Drugi zapis bez pouzdanog vremena bivši član ne dobiva.
- **Nastavnik.** Nastavnik kolegija čita dokument uživo i u reprodukciji kao rad nositelja (po `documentId`). Isti je to rad, nema posebne rute.

`student.work-team-document.get` i `teacher.work-team-document.get` vraćaju isto tijelo, uniju po `state`:

- `disabled`: timovi su isključeni ili tim radi u odvojenim dijelovima;
- `none`: student nije u timu ili dokument još nitko nije započeo;
- `ready`: `{documentId, changes:[{revision, author:{givenName, familyName}, acceptedAt}], notice: "not_authorship_evidence"}`. Svaka prihvaćena promjena navedena je redom lanca, uz minutu prihvaćanja (nikad sekundu). Dokument otvoren bez ijedne promjene je `ready` s praznim `changes`, pa nastavnik ima njegov `documentId` i prije prve promjene. Najviše `WORK_TEAM_DOCUMENT_CHANGES_MAX` (20 000) promjena; više od toga je 503.

Tko je poslao promjenu znači mjesto i izvor promjene, a ne tvrdnju o autorstvu (pravilo 1), pa je napomena obvezna. Zapis ne broji, ne uspoređuje i ne rangira članove. Studentu ga daje samo dok je sadašnji član.

Kartica doprinosa za `shared_document` broji iz istih odsječaka: svaki član dobiva točke koda koje su umetnuli njegovi događaji i koje su još u dokumentu, po kategoriji (`teamDocumentParts`, `server/evidence/team-document`). I dalje nema postotka, ranga ni oznake „najmanje doprinio” (pravilo 2). Izvor zapisa po predaji (SRV-1222) u ovoj bazi ne postoji, pa ruta doprinosa i dalje daje `disabled`. Rad dokumenta v4 udio ne računa (F4-V18-22-R05).

## Dohvat promjena (IP-6)

`evidence.team-changes.post`, `POST /api/v1/evidence/team-changes`, daje sadašnjem članu tima promjene zajedničkog rada nakon revizije koju već ima. Tijelo je zatvoreno: `{documentId, fromRevision}`, a `fromRevision` je broj zapisan kao niz znamenaka; `"0"` traži sve od početka. Ruta traži `ductus-protocol: 1` i `Origin`, kao replay.

- **Tko.** Samo sadašnji član tima čiji je to rad, po istom uvjetu kao ostala čitanja članova. Svi drugi dobivaju isti 404 `not_found`: bivši član, i kad je rad otvorio, drugi tim, nastavnik i druga ustanova. Kad su timovi na zadatku isključeni, 404 dobivaju svi.
- **Odgovor.** `{format: "ductura.team-changes.v1", notice: "not_authorship_evidence", headRevision, headSegmentHash, baseSegmentHash, changes: [{revision, segmentHash, segment, author: {givenName, familyName}}], hasMore}`. Uvijek `no-store`.
- **Bajtovi.** `segment` nosi točne spremljene bajtove odsječka. Prije slanja server provjerava njihov sažetak; odsječak koji nedostaje ili se ne slaže daje 503 sa `stage: "storage"`, nikad djelomičnu stranicu.
- **Autor.** Dolazi iz `evidence.segment_author`, nikad iz odsječka. Znači tko je promjenu poslao, a ne tvrdnju o autorstvu (pravilo 1), pa je napomena obvezna. Odgovor izvan bajtova odsječka ne dodaje vrijeme, oznaku rada bez veze, zbroj ni poredak, i nema identifikatora osobe.
- **Stranica.** Najviše 256 promjena i najviše 8 MiB. `hasMore` kaže da do glave ima još; sljedeći zahtjev kreće od zadnje primljene revizije. Oznake stranice nema.
- **Jedna snimka.** Članstvo, rez, glava, popis i autori čitaju se jednim upitom. Članstvo se provjerava na početku svake stranice, pa onaj tko u međuvremenu izađe iz tima sljedeću ne dobiva.
- **Predaja.** Dok predaja stoji, promjene i autori režu se na predanoj reviziji, a glava je ta revizija.
- **409 `record_changed`.** Član je tražio reviziju koju zapis nema. Pristup se provjerava prije toga, pa tko nije član dobiva 404.
- **Vlastita ograničenja.** Dohvat ima svoju granicu po mreži i po osobi i ne troši onu iz koje ide spremanje. Veličine su u `server/traffic/`.
- **Red pred bazom.** Dohvati istodobno drže najviše dvije petine bazena veza (4 od 10). Višak čeka najviše 2 sekunde, a zatim, ili kad je red pun, dobiva 503 sa `stage: "context"` i `retry-after`. Spremanje i ostale rute ne ulaze u taj red. Mjerenje je u [docs/nalazi/ip-6-dohvat-promjena.md](../nalazi/ip-6-dohvat-promjena.md).
- **Bez zapisa pristupa.** Član čita rad svojeg tima, pa zapis pristupa ne nastaje, kao ni kad student čita svoj rad.

Prekidač je samo u webu (IP-8); server ga nema.

## Predaja tima (NF-S-TIM-DOK-SRV-3)

Predaja dokumenta tima ide postojećim rutama predaje; nova ruta ne postoji.

- **Tko predaje.** Predaju pokreće bilo koji sadašnji član (pravilo 11: tuđa nepotpunost ne sprječava predaju). Zahtjev, predaja, lanac i potpisana potvrda zadržavaju nositelja kao `principalId`, pa se format potvrde, rekonstrukcija i provjera bez mreže ne mijenjaju. Člana koji je kliknuo baza bilježi u zasebnoj tablici, nikad prema podatku klijenta.
- **Potvrda svakom članu.** Uz predaju baza upisuje po jedan redak za svakog člana koji je bio u timu u trenutku klika kojim je predaja zatražena, s vremenom tog klika. Klikača i članove baza bilježi uz zahtjev, pa član koji predaju samo dovrši nije zabilježen kao onaj koji ju je pokrenuo. Svaki član čita istu potpisanu potvrdu i prenosivi zapis kroz postojeće rute. U `student.submission-history.get` predaja dobiva aditivno polje `teamConfirmedAt`: vrijeme potvrde pozivatelja. Vrijednost je `null` za vlastiti rad i za člana koji je ušao nakon klika; polje je u shemi neobavezno samo radi starijih klijenata, a poslužitelj ga uz predaju uvijek šalje. Povlačenje ga nikad nema.
- **Tko je predao (GR-23-SRV).** Ista predaja u `student.submission-history.get` nosi i aditivno polje `teamMembers`: članove tima u trenutku klika, po prezimenu, svakoga s vremenom potvrde (`confirmedAt`), a `submitted` je `true` točno kod člana koji je predao. Predaja vlastitog rada i povlačenje polja nemaju. Ime ima do 255 znakova, koliko ih sprema baza, a `null` je kad ga poslužitelj više nema. Čita ga samo sadašnji član tog tima (`app.my_team_submission_members`), pa i onaj koji je ušao poslije klika. Član koji je u međuvremenu izašao ostaje naveden na predaji koju je potvrdio, a sam je više ne čita. Nastavničke povijesti ovo polje nemaju.
- **Zamrzavanje.** Predan dokument je zamrznut kao i vlastiti rad: commit je odbijen dok predaja nije povučena (pravilo 14).
- **Povlačenje.** Povlači bilo koji sadašnji član. Povlačenje bilježi i člana koji ga je pokrenuo, a potvrda povlačenja nosi nositelja.
- **Prihvaćanje.** Odluku nastavnika (`work.submission-acceptance.get`) čita svaki sadašnji član. Donosi je samo nastavnik.
- **Izjava o GenUI-ju.** Za sada vrijedi nositeljeva izjava, a obavezna izjava i dalje blokira predaju (`ZD428`). Izjave ostalih članova i kasnu dopunu daje IZJAVA-SRV.
- **Bivši član.** Član koji izađe iz tima, uključujući nositelja, više ne predaje, ne povlači i ne čita stanje, povijest, potvrdu ni prihvaćanje tima. U arhivi zadržava samo popis predaja nastalih dok je bio član. Njegov redak potvrde ostaje u bazi kao zapis, a čitaju ga samo sadašnji članovi. Prenosivi zapis zato treba preuzeti dok je član.
- **Rok.** Predaja dokumenta tima mjeri se rokom tima: rokom zadatka uz produljenja za sve studente. Osobno produljenje ili iznimka jednog člana ne pomiče rok tima. Iznimku za cijeli tim daje zaseban zadatak; do tada nastavnik ne može produljiti rok jednom timu.
- **Granice.** Nastavnička povijest predaje vodi se po nositelju.

## Zajednička pravila ruta

Neispravan id u putanji je 404 (isti kao tuđe i nepoznato, C-23); neispravan id ili vrijednost u tijelu (`studentId`, `teamId`, `action`, veličine) je 422 `invalid_input`. `minSize` veći od `maxSize` shema ne izražava, pa ga provodi rukovatelj kao 422 (vektor `min-above-max`).

401 `unauthorized`, 404 `not_found` (isti za tuđe, nepoznato i neispravno, C-23), 503 `unavailable`; mutacije `MUTATION_GUARD`, 415, 400 `invalid_json`, 422 `invalid_input`. Odgovori nose `cache-control: no-store`. Nema nove vrste obavijesti, nijednog novog koda greške ni izmjene postojećeg ugovora.

## Pretpostavke

1. Dodana je ruta `teacher.work-teams.post` (nije u opisu zadatka): nastavnik mora moći osnovati prazan tim da bi `teacher_assigned` radio; najmanji aditivni ugovor.
2. `student.work-team.get` u stanju `none` nosi `formation` i `openTeams` (id i broj članova, bez imena), jer bez toga student ne bi znao koji `teamId` poslati za `join`. Aditivno; ne otkriva imena tuđih timova.
3. `PUT` postavke vraća postavku na snazi (200), a ne `{updated: true}`, da klijent ne mora ponovno čitati.
4. Ime odgovora `workState` ima zatvoren skup od tri činjenice; ne ulazi u ocjenu.
5. Putanje inventara su `app/api/...` kao u ostalim novim rutama vala 19; izvor `Ductus#2055 c.7147669559`.
6. Pristup: `course_teacher` za nastavnika kolegija (nositelj, suradnik, nastavnik grupe po postojećim pravilima), `student_enrolled` za studenta.
