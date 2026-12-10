# Prijedlog pitanja za razgovor o radu v1

**Status: ugovor zadatka PROC-RAZGOVOR-SRV** (`pitanja-za-razgovor-o-radu`, `Risk: critical`). Izvor je nalog na Ductus#2064 (c.7529236184; Daniel 8. 12. 2026., „sada”). Ugovor je aditivan: nova ruta, nova tablica troška i dvije nove funkcije; nijedna postojeća ruta, polje ni funkcija se ne mijenja. API 1.253.0.

Kod:

- migracija `db/main/migrations/20261221770000_interview_question_suggestion.sql`;
- pgTAP `db/main/tests/326-interview-question-suggestion.sql`, redci u `002-matrix-coverage.sql`, `030-institution-access-matrix.sql`, `032-institution-assignments.sql` i katalogu sheme u `170-assistant-access.sql`;
- ruta `server/contracts/routes/interview-question-suggestions.ts` (`work.interview-question-suggestions.post`), vektori `server/contracts/vectors/work.interview-question-suggestions.post.json`;
- upute, izvlačenje teksta i parser odgovora `server/domain/assistant/interview-questions.ts` (izvoz kroz `server/external/assistant`);
- priključak baze `server/database/interview-question-suggestions/`, HTTP rub `server/http/assistant/interview-question-suggestions.ts`, montiran u `server/server.ts` s istim pružateljem kao ostale rute Asistenta;
- lažni dev server `packages/test-fakes/dev-server/interview-question-suggestions-routes.ts`.

## Ruta

| Ruta                                                             | Operacija                                  | Tijelo | Odgovor |
| ---------------------------------------------------------------- | ------------------------------------------ | ------ | ------- |
| `POST /api/v1/works/{documentId}/interview/question-suggestions` | `work.interview-question-suggestions.post` | nema   | 200     |

Odgovor 200 je `{ revision, truncated, questions }`:

- `revision`: predana revizija čiji je tekst poslan;
- `truncated`: `true` kad je tekst bio dulji od granice (`INTERVIEW_WORK_TEXT_MAX_BYTES`, 96 KiB UTF-8) pa je poslan samo njegov početak;
- `questions`: 1 do 8 pitanja, svako 1 do 2000 znakova. Upute traže 5 do 8; pitanja koja parser odbaci (niže) se ne nadomještaju.

Odbijanja:

| Status | Kod                      | Kada                                                                                                                         |
| ------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 401    | `unauthorized`           | nema žive sesije                                                                                                             |
| 403    | `origin_*`, `cross_site` | čuvar mutacije (rub)                                                                                                         |
| 404    | `not_found`              | student vlasnik rada, nastavnik drugog kolegija, druga ustanova, nepostojeći i neispravan rad (jedan odgovor, C-23)          |
| 409    | `work_not_submitted`     | rad nema žive predaje (nije predan ili je predaja povučena)                                                                  |
| 409    | `ai_budget_exceeded`     | dosegnuta granica ustanove (iznos ili dnevni broj zahtjeva)                                                                  |
| 503    | `ai_disabled`            | poslužitelj nema pružatelja (nema ključa) ili ustanova nema objavljenu konfiguraciju troška                                  |
| 503    | `unavailable`            | greška pružatelja, istek, odgovor bez ijednog upotrebljivog pitanja, tekst koji ne odgovara svom sažetku, neočekivana greška |

## Tok

1. Sesija (401) i ID rada iz putanje (neispravan ID je isti 404).
2. `assistant.begin_interview_suggestion(document)`: odnos prema radu odlučuje `institution.work_interview_context` kao za svako pisanje u pripremu razgovora (uloga `teacher`: nastavnik ili mentor rada). Zatim objavljena konfiguracija troška službe i ustanove (inače `ai_disabled`), dnevni broj zahtjeva po računu i zadatku kad ga je ustanova postavila, i rezervacija `reserve_micro` u četiri postojeća brojača istim redom kao `assistant.begin_request` (inače `budget_exceeded`). Odbijanje ne piše redak.
3. Poslužitelj bez pružatelja oslobađa rezervaciju i odgovara 503 `ai_disabled` (P6: nema drugog pružatelja). Provjera je nakon odnosa, pa istekla sesija i dalje dobiva 401, a tuđi rad 404.
4. Tekst žive predaje preko postojećih RPC-ova rute `teacher.work.submitted-version.get` (`app.teacher_work_get`, `app.assignment_submissions`, `collaboration.read_live_state`), provjeren prema svom SHA-256. Čitanje upisuje redak dnevnika pristupa površine `submitted_text`, kao i nastavnikovo čitanje predane verzije. Svako odbijanje nakon rezervacije je oslobađa.
5. Jedan poziv jedinog pružatelja iz konfiguracije poslužitelja (isti adapter i isti DPA kao ostale rute Asistenta, bez novog servisa), bez alata.
6. `assistant.finish_interview_suggestion(request, sent, actual)`: prijavljeni iznos, ili cijela rezervacija kad ishod nije poznat (istek, prekid, greška bez iznosa). Zatim pitanja ili 503.

## Što ide pružatelju (N-2, C-32)

Ulaz porta gradi samo `interviewQuestionsPortInput(workText, modelId)`:

- upute iz koda (`INTERVIEW_QUESTIONS_INSTRUCTIONS`), nikad iz zahtjeva;
- jedan dio podataka `{ kind: "paragraph", text, truncated }` s tekstom predane revizije. `workTextOf` iz kanonskog dokumenta čita samo nizove `text` i popise djece (`nodes`, `children`, `content`, `items`, `rows`, `cells`); atributi, oznake, ID-evi i vremena se ne čitaju;
- bez alata, s modelom iz konfiguracije poslužitelja.

Ne ide ništa iz evidencije procesa pisanja: vremena, lijepljenja, uvozi, revizije, zapis ritma, imena, ID-evi rada, studenta i ustanove. Testovi `server/domain/assistant/interview-questions.test.ts` i `server/http/assistant/interview-question-suggestions.integration.test.ts` provjeravaju da ulaz porta ne sadrži nijednu od tih oznaka.

Adapter OpenAI šalje zahtjev sa `store: false` (C-38). Pružatelj API podatke po zadanim uvjetima ne koristi za treniranje; nulto zadržavanje (ZDR) i ugovor nisu riješeni u kodu (vidi `server/external/assistant/README.md` i `docs/nalazi/proc-razgovor-c36.md`).

## Što se ne radi (C-9, C-32, C-33, C-35, C-37)

- Model ne ocjenjuje rad ni proces pisanja, ne procjenjuje podrijetlo teksta i ne razvrstava studenta. Upute to izričito zabranjuju.
- `parseInterviewQuestions` prihvaća samo `{"questions": [...]}` i odbacuje svako pitanje o autorstvu, podrijetlu teksta, AI-ju, prepisivanju, lijepljenju, ocjeni, bodovima, rangiranju i sumnji, na hrvatskom i engleskom. Filtar je namjerno uzak: „autori” izvora, „procjena” i „podrijetlo podataka” ostaju.
- Ugovor nema polja za ocjenu, bodove, poredak, odluku ni tvrdnju o autorstvu.
- Prijedlog se ne sprema. Nastavnik ga uređuje kao nepouzdan prijedlog; ono što zadrži sprema postojećom rutom `work.interview-questions.post`, pa student ta ista pitanja čita u pripremi razgovora (`work.interview.get`) prema postojećem pravilu vidljivosti (od poziva na razgovor, D-249; C-4).

## Pohrana i pristup

- `assistant.interview_suggestion_request`: jedan redak po rezervaciji (podnositelj, zadatak, rad, razdoblja brojača, rezervacija, stvarni iznos, stanje `reserved` / `settled` / `released`). Nema teksta, pitanja ni odgovora. Prisilni RLS s jednom politikom vlasnika; redak se mijenja samo iz `reserved` u kraj, brisanje i TRUNCATE odbija okidač.
- `ductus_app` izvršava samo `begin_interview_suggestion` i `finish_interview_suggestion`; identitet i ustanova dolaze iz sesije, nikad iz parametra. Kraj zahtjeva smije samo njegov podnositelj.
- Brojači po računu zadržavaju imena iz 20261122100000 (`student_day`, `student_assignment_day`); za ovaj zahtjev ključ nosi račun nastavnika. Brojači su zbroj `coalesce(actual, reserved)` redaka `reserved` i `settled` iz `assistant.cost_ledger` i ove tablice.

## Otvoreno

- **C-3, redak u obavijesti zadatka.** Statični tekst obavijesti je u WEB-u, a obavijest ima otisak s verzijom predloška (`NOTICE_TEMPLATE_VERSION`, `server/domain/notice/fingerprint.ts`). Novi redak traži novu verziju predloška i ponovnu potvrdu obavijesti, što je izvan trake ovog zadatka. Prijedlog teksta retka: „Nastavnik ili mentor može od Asistenta zatražiti prijedlog pitanja za kratki razgovor o predanom radu. Asistent vidi samo tekst predane verzije, ne ocjenjuje rad i ništa ne zaključuje o autorstvu; pitanja koja nastavnik spremi vidite u pripremi razgovora.”
- Zastarjela rezervacija (zahtjev bez kraja, npr. pad procesa) ostaje ubrojena dok je ne zatvori čišćenje; posao čišćenja (`assistant_sweep`) za ovu tablicu još ne postoji. Granica se time nikad ne prelazi, samo se može ranije dosegnuti.
- Regulatorno razvrstavanje (C-36): `docs/nalazi/proc-razgovor-c36.md`.
