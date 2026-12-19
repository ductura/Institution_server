# server/domain/task-plan

Plan koraka zadatka (SRV-STU-PLAN): automatski plan unatrag od roka i cilja riječi. Samo čiste funkcije bez I/O-a i bez čitanja sata; dan je niz `YYYY-MM-DD` koji određuje pozivatelj (zagrebački dan, `../time`).

- **`suggestPlanBackwards`** (`suggest.ts`): od danas do dana roka (oba uključena) najviše 10 koraka, ravnomjerno raspoređenih računajući od roka unatrag; zadnji korak je na danu roka i doseže cilj. `words` je ukupan broj riječi rada do kraja tog dana (cilj puta k/n, zaokruženo prema gore). Ishodi: `planned`, `deadline_passed`, `invalid_input`.

Pomagalo za planiranje studenta, ne dokaz ni ocjena: ne pomiče rok, ne blokira predaju i ne rangira. Ništa ne uvozi izvan mape.
