# Čitanje postavki

`readSettingsValues` čita postavke iz opsega žive sesije. Za razinu ustanove `settings.read_institution_values()` daje pun popis administratoru, a nastavniku i studentu daje samo `citation.style` i `lekta.profile`. `settings.read_values` poslužuje ostale razine. Današnji ključevi pripadaju svaki jednoj razini pa naslijeđene vrijednosti dolaze iz kataloga.

## Stil citiranja

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

Koji stil vrijedi za rad određuje baza, a čita ga samo `citation-style.ts` (ARH-E5). Dva su odgovora, svaki sa svojim čitačima:

- trenutačna postavka `citation.style` ustanove, i za predani rad: `readAssignmentCitationStyle` zove `app.my_citation_style` (student zadatka), a `readWorkCitationStyle` zove `app.work_citation_style` (tko ima odnos s radom);
- stil rada (D-332): za predani rad onaj koji je vrijedio u trenutku predaje, inače trenutačna postavka. `readMySubmittedCitationStyle` i `readAssignmentSubmittedCitationStyle` zovu `app.my_submitted_citation_style`, a `readWorkSubmittedCitationStyle` zove `app.work_submitted_citation_style`. Rad vraćen na doradu ili povučen nema živu predaju pa do sljedeće predaje slijedi trenutačnu postavku.

Ako ustanova nije ništa spremila ili se vrijednost ne može razriješiti, vrijedi `fpzg`. Stil fakulteta koji dolazi iz Lekte i nema tog zamjenskog stila čita `server/database/work-export` (FAK-4-SRV). Stil se ne izvodi iz `settings.read_institution_values()`. `readLektaProfile` vraća profil koji studentov rad sada slijedi (`app.my_work_rules`: izbor studenta, postavka ustanove ili fakultet koji izvodi kolegij) i ne ovisi o stilu.

## Pravila oblikovanja predanog rada

Predani rad zadržava pravila oblikovanja koja su vrijedila pri predaji, a rad u izradi slijedi trenutačna (LEKTA-PRAVILA-PRI-PREDAJI, odluka vlasnika od 24. 12. 2026., po načelu D-332).

- Klik predaje (`server/evidence/submission.ts`) u istoj transakciji javlja bazi izdanje Lekte koje poslužitelj koristi. Okidač `pin_format_rules` uz zahtjev za predaju bilježi to izdanje i profil koji rad slijedi. Uz njih pamti izvor (`rules_origin`) i razlog (`rules_reason`). Ako računanje profila padne, predaja svejedno uspije, bez profila i s razlogom `not_computed`. Izvor i razlog čita samo student (`app.my_submitted_rules_origin`).
- `readSubmittedRules` čita zapis žive predaje: za studenta zadatka (`app.my_submitted_rules`). Povučen ili vraćen rad nema živu predaju. Izvozi čitaju pravila po verziji (`server/database/work-export/format.ts`).
- `rulesInForce` iz zapisa bira profil i pravila. Predan rad uvijek slijedi zapisani profil. Zapis bez izdanja (klik na poslužitelju od prije ove izmjene) dobiva prvo izdanje (`LEKTA_FIRST_RELEASE`). Predajama od prije zapisa profil je jednom upisala migracija `20261227530000`.
- Pravila starijih izdanja vraća `lektaRulesOf(profil, izdanje)` iz `server/domain/lekta/history.json`, u kojem su samo razlike.

## Osobne postavke

`readPersonalSettings` i `writePersonalSettings` (POST-SRV-OSOBNO-TEMELJ) čitaju i pišu pozivateljeve retke razine `personal` u `settings.value`, bez nove tablice. Čitanje je `settings.read_values('personal', NULL)`, koja vraća samo pozivateljeve retke. Za `messages.allow_from` ista transakcija čita i `settings.read_institution_allow_from()` (ARH-SRV-10): vrijednost pozivateljeve ustanove za taj jedan ključ ili `NULL`, pa osoba bez svojeg retka vidi pravilo koje se na nju primjenjuje. Čita i `settings.read_institution_locks()` (ARH-E5): samo nazive ključeva koje je pozivateljeva ustanova zaključala, bez vrijednosti. Zaključan osobni ključ u odgovoru ima `bound: {locked: true}`, a bez svojeg retka i izvor `institution`; nazivi ključeva koji nisu osobni ne izlaze iz poslužitelja. Pisanje zove `settings.set_value('personal', …)` za svaki ključ u jednoj `withActor` transakciji i zatim isto čitanje; odbijanje bilo kojeg ključa (ZD409, ZD422) vraća transakciju, pa se ne mijenja nijedan ključ.

## Prag neaktivnosti sesije

`createIdleMinutesFor(withActor)` daje čitač `network.session_idle_minutes` za `createIdleTracker` (MAIN-FIX-ISTEK). Čita ga kroz `settings.session_idle_minutes()`, koju smije zvati svaka živa sesija: funkcija vraća samo vrijednost tog ključa s razine `network_security`, a ako vrijednost nije cijeli broj ili nije spremljena, vraća NULL. Bez sesije baca ZD401. Uspješno pročitanu vrijednost čitač čuva 60 s po tokenu (ključ je SHA-256 tokena), a neuspjeh ne čuva i vraća null, pa vrijedi zadanih 30 minuta. Granice od 15 do 120 provjerava tracker (`idleLimitMinutes`). `server/server.ts` čitač predaje `startServer` kao `idle`.

## Ograničenja broja zahtjeva

`createRateLimitSettingsReader(query)` čita spremljene `network.rate_limit_*` kroz `settings.rate_limits()` (ARH-S5g). Limiter radi prije sesije, pa funkcija ne traži sesiju; vraća samo tih sedam ključeva s globalne razine `network_security`, a izvršiti je smije samo `ductus_app`. Ključ koji nije spremljen ne vraća se. Čitač vraća vrijednosti kakve jesu, a granice provjerava `server/http/rate-limit/live-limits.ts`. Redak neočekivanog oblika ili ponovljen ključ ruši cijelo čitanje, pa ostaju zadnje poznate granice.
