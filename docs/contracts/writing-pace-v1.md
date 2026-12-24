# Ugovor: tempo pisanja (writing-pace-v1)

SRV-TEMPO-PISANJA-RUTA (Ductus#2071; Daniel 11. 12. 2026. kroz Graditelja, c.7627669847). Nastavak SRV-TEMPO-PISANJA (domena `server/domain/writing-pace`). API 1.298.0, aditivno uz `openapi/v1.json`.

## Ruta

- `GET /api/v1/student/assignments/{assignmentId}/writing-pace` (`student.assignment-writing-pace.get`).
- Odgovori: 200; 401 bez žive sesije; 403 kad je `Sec-Fetch-Site` poslan, a nije točno `same-origin`; 404 za nastavnika, studenta drugog kolegija, drugu ustanovu, nepoznat i neispravan `assignmentId` (isti odgovor); 503 kad server ne može jamčiti odgovor.

## Tijelo

```json
{
  "scope": { "wordMin": 3000, "wordMax": 4000 },
  "dueAt": "2027-01-10T22:59:00.000Z",
  "deadlineDay": "2027-01-10",
  "today": "2026-12-31",
  "wordsNow": 1000,
  "pace": { "status": "planned", "wordsPerDay": 182, "remainingWords": 2000, "daysLeft": 11 },
  "history": [{ "day": "2026-12-02", "words": 0, "change": 0 }]
}
```

- `scope`: raspon riječi trenutačne verzije zadatka; svaka granica je `null` kad nije zadana. Cilj je `wordMin`, inače `wordMax`.
- `dueAt`: studentov rok (produljenje kad postoji, inače rok verzije). `deadlineDay`, `today` i svaki dan povijesti su kalendarski dani Europe/Zagreb.
- `wordsNow`: riječi studentova vlastitog tekstualnog rada na kraju današnjeg dana, brojene na serveru kao u editoru (`documentWordCount`); 0 prije nego rad postoji; `null` kad zadatak nije tekst (prezentacija, tablica).
- `pace`:
  - `planned` `{wordsPerDay, remainingWords, daysLeft}`: riječi koje nedostaju podijeljene na dane od danas do dana roka (oba uključena), zaokruženo prema gore;
  - `reached`: cilj je dosegnut;
  - `deadline_passed` `{remainingWords}`: dan roka je prošao; nema plana i ništa se ne kaže o studentu;
  - `no_scope`: zadatak nema raspon riječi;
  - `unavailable`: nema broja riječi (`wordsNow` je `null`).
- `history`: po jedan redak za svaki od zadnjih 30 dana zaključno s danas. Zadnja spremljena verzija dana (s čuvanom kontrolnom točkom) kaže gdje je dan završio; dan bez verzije nosi prethodni; `change` smije biti negativan. Prazno kad je `wordsNow` `null`. Verzija čije tijelo server ne može pročitati (npr. odrezano predajom) nije točka povijesti.
- Zajednički dokument tima: `wordsNow` i `history` broje riječi zajedničkog dokumenta. Isti su svakom sadašnjem članu i ne pripisuju se nijednoj osobi.

## Pristup i podaci

- Pristup iz odnosa (C-23): samo otvoreno studentsko članstvo kolegija zadatka, kao `student.assignments.get`. Čita se samo pozivateljev vlastiti rad, a u timu sa zajedničkim dokumentom taj dokument, dok je pozivatelj sadašnji član (D-342); pozivatelja i ustanovu daje sesija, nikad zahtjev.
- Baza: `institution.student_writing_pace(uuid)` i pomoćna `app.student_own_work_pace_points(uuid, date, date)` (migracija `20261222240000_writing_pace.sql`), obje STABLE SECURITY DEFINER bez pisanja; pgTAP `db/main/tests/343-writing-pace.sql`.
- Tekst rada ne izlazi sa servera: baza daje samo dokument, reviziju, sažetak i dan; server tijela čita postojećim vlasničkim čitanjem kontrolnih točaka (`app.read_replay_checkpoints`, student ne piše zapis pristupa) i vraća samo brojeve.

## Granice (PRODUCT §5)

Pomagalo za čitanje: ne blokira, ne rangira, ne uspoređuje osobe, ne ulazi u ocjenu ni izvoz. Nema nastavničke inačice rute (nastavnik i dalje dobiva 404); ako je zatreba, to je zaseban zadatak s vlastitim zapisom pristupa.
