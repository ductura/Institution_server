# server/public-verification

Javna provjera potvrde predaje prema [Karti servera](../../docs/server-map.md).

## Što radi

Za dvije vrijednosti iz QR-a potvrde (id predaje i SHA-256 predanog teksta) provjerava veže li potpisana potvrda točno taj tekst (✓ C-6). Čita `app.public_receipt_verification` bez sesije, zatim sam provjerava Ed25519 potpis potvrde ključem koji je baza vratila. Odgovor je samo podudara li se, a kad se podudara još i vrijeme predaje, vrijeme potpisa i id ključa.

Isto provjerava i po kodu potvrde (16 znakova u 4 skupine po 4, velika slova, kako ga potvrda ispisuje) kroz `app.public_receipt_verification_by_code`. Nepoznat ili neispravan kod i kod predaje bez vezane potvrde daju isti odgovor „ne podudara se”.

Za dvije vrijednosti iz QR-a ispisanog crteža (id verzije crteža i SHA-256 njezine datoteke) kaže samo podudaraju li se (TEH-135), kroz `institution.public_work_drawing_match`. Nepoznata verzija i tuđi otisak daju isti odgovor „ne podudara se”. Slika, tekst, ime, naziv datoteke i vrijeme ne izlaze.

## Tko ga zove

`http`, ruta `public.verification.post` (`POST /api/v1/public/verification`), i ruta `public.verification-code.post` (`POST /api/v1/public/verification/code`), koje otvara javna stranica `/provjera` bez prijave. Crtež provjerava ruta `public.drawing-verification.post` (`POST /api/v1/public/verification/drawing`). Sve tri dijele isto ograničenje po adresi. Ruta ne čita, ne izdaje i ne mijenja sesiju (D-09).

## Koje podatke dira

Samo čita, kroz uske funkcije u glavnoj bazi: potpisanu potvrdu predaje i njezin ključ potpisa, a za crtež samo podudara li se otisak s verzijom. Ništa ne piše. Ime, kolegij, zadatak i tekst nikad ne izlaze iz modula.

## Što izvozi

`createPublicVerification(withActor)`, `createPublicVerificationByCode(withActor)`, `createPublicDrawingVerification(withActor)` i tipove odgovora (`PublicVerificationAnswer`, `PublicVerificationResult`, `PublicDrawingVerificationResult`).

## Što ne smije uvoziti

Smije uvoziti samo `domain` i `database` (tip `WithActor`).
