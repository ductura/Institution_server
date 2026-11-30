# server/review-flags/autotyper

Zastavica autotipkača (A1-AUTOTIPKAC-ZASTAVICA; odluka vlasnika C14 od 30. 11. 2026.: „može ovo”). Promjenu teksta Ustava (D-01, pravila 4 i 13) radi orkestrator, ne ovaj kod.

## Pravilo (`rule.ts`)

Ulaz su samo naleti ritma unosa: razmaci u milisekundama, bez tipki i sadržaja. Nalet se ocjenjuje tek kad ima barem `BURST_MIN` (30) razmaka. Nalet je „strojnog ritma” kad su razmaci gotovo jednaki (koeficijent varijacije ispod `CV_MAX`, 0,15) ili kad se isti razmak (±`REPEAT_TOLERANCE_MS`, 2 ms) ponavlja u više od `REPEAT_SHARE` (0,5) razmaka. Rad je „za pregled” kad ima barem `FLAG_MIN_BURSTS` (2) takva naleta. Pragovi su imenovane konstante; mijenjaju se nakon probe na izmišljenim podacima, nikad procjenom. Isti naleti uvijek daju isti odgovor; nema modela ni stanja.

Oznaka je signal za pregled nastavnika, ne kazna ni presuda o autorstvu. Ne blokira predaju i ne ulazi u ocjenu ni izvoz. Student vidi isto što i nastavnik.

## Postavka (`setting.ts`)

`config/faculties/<fakultet>/autotyper-flag.json` je točno `{"format": "ductura-faculty-autotyper-flag-v1", "enabled": true}` da bi oznaka radila. Sve ostalo (nema datoteke, pogrešan oblik, dodatni ključ) je isključeno. U repou nijedan fakultet nema tu datoteku, pa je zadano isključeno; uključuje je samo vlasnikov PR. Nastavnikov prekidač ritma i dalje vrijedi: kad je ritam isključen, nema naleta i ništa se ne ocjenjuje.

## Testovi

`rule.test.ts` (jednaki i ponovljeni razmaci, ljudski ritam, kratki i neispravni naleti, prag broja naleta) i `setting.test.ts` (točan oblik, sve ostalo isključeno, fakulteti u repou isključeni).
