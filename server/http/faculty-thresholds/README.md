# faculty-thresholds

HTTP edge of `institution.origin-thresholds.get`, `institution.origin-thresholds.put` and
`work.origin-thresholds.get` (SRV-1111, P-1 pravilo 12): administrator ustanove čita i zamjenjuje
pragove fakulteta po vrsti podrijetla; vlasnik rada i čitatelji rada čitaju usporedbu
(`in_line`, `for_review`, `exceeded`) samo za vrste koje imaju prag. Nema zadanih pragova. Tko smije
odlučuje baza (`app.origin_thresholds_*`, `app.work_origin_threshold_status`, 20261213100400).
Usporedba je izjava o skladu s pravilima fakulteta, ne ocjena studenta, i ništa ne blokira.
Od NF-NAS-6-SRV (20261221760000) svaka stavka nosi i izmjereni udio (`measuredPercent`, X) i prag fakulteta (`thresholdPercent`, Y); `in_line` je točno
X ≤ Y. Studentu i nastavniku isti odgovor.

Od NF-ORIG-SEDMA-VRSTA (20261223380000, API 1.328.0) iste četiri rute imaju drugu verziju sa
sedmom vrstom `unknown_input` (`institution.origin-thresholds-second.get`,
`institution.origin-threshold-second.put` i `.delete`, `work.origin-thresholds-second.get`). Prva
verzija nikad ne prikazuje `unknown_input`. Ugovor:
[docs/contracts/origin-composition-v2.md](../../../docs/contracts/origin-composition-v2.md).

`typed` (D-345) i `unknown_input` (D-343) nemaju prag ni u jednoj verziji: `PUT` je 422 tek iza provjere uloge, `DELETE` ostaje 204, a popis i usporedba ih ne vraćaju. Popisi vrsta u `index.ts` zato namjerno ostaju na šest i sedam. Pojedinosti: [origin-composition-v2.md](../../../docs/contracts/origin-composition-v2.md).

Od R-155 (20261229270000, API 1.514.0) predani rad trajno zadržava pragove koji su vrijedili u trenutku predaje. Oba čitanja rada to kažu u polju `rules`, isto studentu i nastavniku: `current` (rad nije predan ili je povučen), `submission` (`changedSince`) ili `unknown` (rad je predan prije ove promjene, a trag ne daje siguran odgovor; usporedba je tada prazna). Vrijeme se ne navodi, jer bi uz skrivena imena moglo otkriti čiji je rad. Rad vraćen na doradu zadržava pravila svoje predaje do nove predaje.

Od R-122 (20261231200000) nastavnik kolegija može suziti koje se vrste uspoređuju: `teacher.course-origin-threshold-kinds.get` i `.put`, `{ courseId, kinds }`. `null` znači da kolegij nije ništa suzio, a `[]` da se ne uspoređuje nijedna vrsta. Pragove i dalje određuje samo fakultet. Tko ne predaje kolegij, dobiva 404.
