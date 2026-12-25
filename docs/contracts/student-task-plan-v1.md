# Ugovor: plan koraka zadatka (student-task-plan-v1)

SRV-STU-PLAN (stu-plan-srv; nalog orkestratora Ductus#2074, c.7859272411). Plan koraka koji student sam vodi za jedan zadatak prelazi iz localStorage-a preglednika na poslužitelj (TasksDesk, WeekDesk), uz automatski plan unatrag od roka i cilja riječi. API 1.378.0, aditivno uz `openapi/v1.json`.

## Rute

- `GET /api/v1/student/assignments/{assignmentId}/plan` (`student.assignment-plan.get`): plan i njegova verzija.
- `PUT /api/v1/student/assignments/{assignmentId}/plan` (`student.assignment-plan.put`): zamjena cijelog plana, samo na verziji koju je uređaj zadnju pročitao.
- `GET /api/v1/student/assignments/{assignmentId}/plan/suggestion?wordGoal=N` (`student.assignment-plan-suggestion.get`): automatski plan unatrag od roka; ništa ne piše.
- Odgovori: 200; 401 bez žive sesije; 403 na čitanju kad je `Sec-Fetch-Site` poslan, a nije točno `same-origin` (na PUT-u ga daje sloj izvora); 404 za nastavnika, mentora i njegovu zamjenu, drugog studenta, studenta drugog kolegija, završeno članstvo ili mentorstvo, drugu ustanovu, nepoznat i neispravan `assignmentId` (isti odgovor); 409 `conflict` na PUT-u kad plan više nije na `expectedStateVersion` (ništa se ne piše, uređaj plan čita ponovno); 422 `invalid_input` za oblik izvan ugovora; 503.

## Plan

```json
{
  "steps": [
    { "id": "s1", "text": "Napisati uvod", "done": false, "day": "2027-01-05" },
    { "id": "s2", "text": "Pročitati literaturu", "done": true }
  ],
  "stateVersion": "3"
}
```

- Korak: `id` (1 do 32 znaka: slova, znamenke, `_` i `-`, jedinstven u planu), `text` (1 do 120 znakova običnog teksta, ne samo razmaci, bez kontrolnih i dvosmjernih znakova), `done`, neobavezan `day` (stvaran kalendarski dan `YYYY-MM-DD`; nikad ne pomiče rok zadatka). Najviše 20 koraka, u studentovu redoslijedu.
- `stateVersion` je decimalni niz do 2^63 - 1 (nikad JSON broj), brojač prihvaćenih upisa: `"0"` dok plan nije upisan, zatim 1, 2, ... Prazan plan se zadržava (red ostaje) da brojač ne ide unatrag.
- `PUT` tijelo: `{expectedStateVersion, steps}`; prihvaća se samo kad je plan još na `expectedStateVersion`, tada se verzija diže za jedan. Odgovor je plan kakav je zapisan.

## Automatski plan

`suggestion` vraća jedan od tri ishoda; dani su kalendarski dani Europe/Zagreb:

- `planned` `{wordGoal, today, deadlineDay, steps: [{day, words}]}`: najviše 10 koraka, ravnomjerno raspoređenih od danas do dana roka (oba uključena) računajući od roka unatrag; zadnji korak je na danu roka i doseže cilj. `words` je ukupan broj riječi rada do kraja tog dana (cilj puta k/n, zaokruženo prema gore). Cilj je upit `wordGoal` (cijeli broj 1 do 1 000 000), inače raspon riječi zadatka (najmanje, inače najviše). Rok je studentov (produljenje kad postoji).
- `deadline_passed` `{today, deadlineDay}`: dan roka je prošao; nema koraka i ništa se ne kaže o studentu.
- `no_goal` `{today, deadlineDay}`: nema `wordGoal` ni raspona riječi u zadatku.
- Svaki upit osim jednog `wordGoal=1..1000000` je 422.

Prijedlog je pomagalo za čitanje i planiranje, ne dokaz ni ocjena: ne blokira predaju, ne rangira i ne uspoređuje osobe (PRODUCT §5). Student zadržava korake koje sam odabere kroz `PUT`.

## Pristup i podaci

- Pristup iz odnosa (C-23): samo student tog rada (`institution.work_relation`): otvoreno studentsko članstvo kolegija zadatka ili aktivno mentorstvo tog studenta (rad bez kolegija). Upis odnos provjerava još jednom nakon čekanja, pa odnos koji je u međuvremenu završio ne zapisuje ništa. Istek uloge mentora ne zatvara studentov plan. Tablica ima forsirani RLS po sesiji. Pozivatelja i ustanovu daje sesija, nikad zahtjev. Novo mentorstvo je novi zadatak s vlastitim, praznim planom.
- Baza: `institution.student_task_plan` te `institution.student_task_plan(uuid)` i `institution.set_student_task_plan(uuid, bigint, jsonb)` (migracije `20261225100000_student_task_plan.sql` i `20261227970000_task_plan_mentored_work.sql`); pgTAP `db/main/tests/359-student-task-plan.sql` i `510-task-plan-mentored-work.sql`. Rok, današnji dan i raspon dolaze iz `institution.student_task_plan_basis(uuid)`.
- Domena: `server/domain/task-plan` (`suggestPlanBackwards`).
- Osobni podaci: tekst koraka koji student sam upiše; ne ulazi u dokaze, predaju, ocjenu ni izvoz za nastavnika.

## Pretpostavke

- Nova ruta umjesto proširenja `student.assignments.get` (novo obavezno polje bi bilo lomljenje ugovora).
- Server ne generira tekst koraka automatskog plana (jezik sučelja je klijentov): daje samo dan i ukupan broj riječi.
- Selidba postojećih koraka iz localStorage-a je posao klijenta (čitanje plana, zatim jedan `PUT` na verziji `"0"`).
