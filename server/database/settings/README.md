# Čitanje postavki

`readSettingsValues` čita postavke iz opsega žive sesije. Za razinu ustanove `settings.read_institution_values()` daje pun popis administratoru, a nastavniku i studentu daje samo `citation.style` i `lekta.profile`. `settings.read_values` poslužuje ostale razine. Današnji ključevi pripadaju svaki jednoj razini pa naslijeđene vrijednosti dolaze iz kataloga.

## Prag neaktivnosti sesije

`createIdleMinutesFor(withActor)` daje čitač `network.session_idle_minutes` za `createIdleTracker` (MAIN-FIX-ISTEK). Čita ga kroz `settings.session_idle_minutes()`, koju smije zvati svaka živa sesija: funkcija vraća samo vrijednost tog ključa s razine `network_security`, a ako vrijednost nije cijeli broj ili nije spremljena, vraća NULL. Bez sesije baca ZD401. Uspješno pročitanu vrijednost čitač čuva 60 s po tokenu (ključ je SHA-256 tokena), a neuspjeh ne čuva i vraća null, pa vrijedi zadanih 30 minuta. Granice od 15 do 120 provjerava tracker (`idleLimitMinutes`). `server/server.ts` čitač predaje `startServer` kao `idle`.
