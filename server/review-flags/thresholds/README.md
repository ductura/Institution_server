# server/review-flags/thresholds

Zastavice „za pregled” s pragovima ustanove i prosjekom razreda (IDE-F3-SRV-ZASTAVICE-PRAGOVI; Daniel 17. 12. 2026., Ductus#2074 c.7807481355; ugovor po prijedlogu Laba c.7817683731). Samo evidencija činjenica o nastanku rada, bez ocjene krivnje: zastavica je signal da nastavnik pogleda rad, ne presuda o autorstvu ni postotak „AI-ja”. Nema modela ni učenja; ništa ne blokira i ne ulazi u ocjenu ni izvoz.

## Pravilo (`rule.ts`)

Tri zastavice, uvijek ovim redom:

| Vrsta           | Mjera                                                                                                    | Jedinica            | Prag                                                          | Za pregled kad |
| --------------- | -------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------- | -------------- |
| `pasted`        | udio teksta zalijepljenog iz nepoznatog izvora (`pasted_unknown` u `work.origin-composition-second.get`) | `percent`           | prag fakulteta za `pasted_unknown` (`work.origin-thresholds`) | mjera > prag   |
| `fast_writing`  | unosa u minuti iz medijana razmaka ritma unosa (60 000 / medijan u ms)                                   | `inputs_per_minute` | `fastWritingInputsPerMinute` iz postavke                      | mjera > prag   |
| `few_revisions` | broj zabilježenih promjena podrijetla teksta                                                             | `changes`           | `fewRevisionsChanges` iz postavke                             | mjera < prag   |

Stanje je `off` kad mjere nema (rad još nema zabilježen tekst, ritam je isključen ili prazan), `threshold_not_set` kad ustanova nema prag (nema zadanih pragova), inače `in_line` ili `for_review`. Mjera jednaka pragu je `in_line`.

Uz svaku zastavicu ide `classComparison`: prosjek iste mjere po studentima istog zadatka koje pozivatelj smije čitati (vlasnik rada uključen), na jednu decimalu. Objavljuje se tek kad mjeru ima barem `CLASS_MIN_STUDENTS` (5) studenata, kao zbirni pregled kolegija (SRV-1704); inače je `suppressed` već na poslužitelju.

## Postavka (`setting.ts`)

`config/faculties/<fakultet>/review-flags.json` je točno `{"format": "ductura-faculty-review-flags-v1", "fastWritingInputsPerMinute": n | null, "fewRevisionsChanges": n | null}`. Sve ostalo (nema datoteke, pogrešan oblik, dodatni ključ, broj izvan raspona) ne postavlja nijedan prag. U repou nijedan fakultet nema tu datoteku; mijenja je samo vlasnikov PR (OC-1).

## Testovi

`rule.test.ts` (stanja, smjer usporedbe, granica pet studenata, prazna mjera) i `setting.test.ts` (točan oblik, sve ostalo bez praga, fakulteti u repou bez praga).
