# Stanje nastavničkog editora

Poslužiteljska pohrana onoga što je paket nastavničkog editora držao u pregledniku (SRV-ED-1, Ductus#2071; LAB-EDITOR §3).

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

## Što radi

`createTeacherEditorStore(withActor)` daje, svaki u jednoj transakciji:

- `usage`, `bankUsage` i `recordUse`: broj uporaba i vrijeme zadnje uporabe predložaka iz banke komentara („Moji komentari”). `usage` čita samo vlastite (`collaboration.list_comment_template_usage`), `bankUsage` sve koje pozivatelj vidi, i dijeljene (`list_comment_bank_usage`), a `recordUse` bilježi uporabu (`record_comment_template_use`); uporaba dijeljenog predloška broji se zasebno po osobi i ne mijenja vlasnikov broj; tuđi nedijeljeni ili nepostojeći predložak je ZD403, port ga vraća kao `not_found`;
- `plans`, `createPlan` i `addStep`: plan dorade (NAST-4) nad `collaboration.list_revision_plans`, `create_revision_plan` i `add_revision_plan_step`. Plan potvrđuje nastavnik rada; na svaku stavku student vlasnik odgovara (`revised`, `kept`), a nastavnik odlučuje (`accepted`, `returned` s razlogom). Drugi redoslijed je ZD409 (`conflict`). Plan, stavka i korak se samo dodaju. Uz `requestKey` `addStep` zove `add_revision_plan_step_with_key`: ponovljeni zahtjev vraća već zapisani korak i ne dodaje novi, ni kad je druga strana u međuvremenu odgovorila.

Pristup odlučuje baza odnosom prema radu (nastavnik rada ili student vlasnik, C-23); tuđi, nepoznati i neispravan rad su isti `not_found`. Vremena su cijele UTC minute (D-24). Ishodi su vrijednosti (`ok`, `unauthenticated`, `not_found`, `invalid_input`, `conflict`, `unavailable`); sve drugo se baca.

Vrsta i rok dogovorenih zadataka zapisnika (NAST-5) su u `server/database/mentorship-consultations`.

Testovi: `teacher-editor.test.ts`.

## Koje podatke dira

Samo pet funkcija glavne baze; korisnik i ustanova dolaze iz sesije.

Uz `requestKey` (ARH-S9b) plan stvara `collaboration.create_revision_plan_with_key` (migracija `20261227392100`), po obrascu iz [server/database/README.md](../README.md), „Ključ zahtjeva”. Ponovljen zahtjev ne stvara drugi plan; odgovor nosi plan prvog poziva.

## Što izvozi

`createTeacherEditorStore`, `plansOf`, `usageOf` i tipove odgovora.

## Što ne smije uvoziti

Ništa osim tipa `WithActor` iz `server/database`.
