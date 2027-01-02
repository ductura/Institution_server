# server/downloads/receipt-pdf

Generator potvrde predaje u području [preuzimanja](../README.md).

## Što radi

Iz pohranjene potpisane potvrde V2 izrađuje A4 stranicu.

Ima li predaja zapisane naslove (`server/database/submission-titles`), stranica navodi naslov rada, naslov zadatka i vremena po zagrebačkom satu s oznakom zone (CET ili CEST). Oznake, točna vremena u UTC-u i cijeli SHA-256 otisak rada su sitno na dnu, pod „Tehnički podaci za provjeru”. Naslovi nisu u potpisanoj potvrdi, nego su zamrznuti pri predaji. Dug naslov lomi se po riječima i završava s „…”. Ime studenta ne ispisuje se.

Predaja bez zapisanih naslova (starija) zadržava stranicu kakvu je imala, istih bajtova: sva polja potvrde i otisak jedno ispod drugog.

QR otvara javnu stranicu ustanove `/provjera`. Ima li predaja vezan kod potvrde, QR vodi na `/provjera#k={kod}`, a kod je ispisan ispod QR-a (dizajn 1.1, koraci 4 do 6). Potvrda bez koda (starija) ostaje ista kao prije: QR nosi identifikator potvrde i otisak, a kod se ne ispisuje. U oba slučaja vrijednosti su samo u fragmentu URL-a, pa ne stižu u zapise poslužitelja.

Ima li predaja pohranjen popis elemenata (TEH-54), iza te stranice slijedi popis: otisak popisa te za svaki element vrsta, naziv, verzija i SHA-256. Popis se ne nalazi u potpisanoj potvrdi, nego je zamrznut pri predaji. Predaja bez popisa i predaja bez elemenata daju samo prvu stranicu, istih bajtova kao prije. Znak kojega nema u ugrađenom fontu ispisuje se kao upitnik.

## Tko ga zove

Poslužiteljski adapter koji je prethodno provjerio pristup i pročitao potvrdu.

## Koje podatke dira

Čita dobivenu potvrdu, popis elemenata, naslove, konfiguriranu adresu ustanove i hrvatske natpise iz kataloga. PDF nema metapodatke o trenutku preuzimanja.

## Što izvozi

`renderReceiptPdf` vraća PDF kao `Uint8Array`. Stranica s naslovima piše pismom izvoza ([merlin/files](../merlin/files/README.md)), koje ima i grčki i ćirilicu. Font stranice bez naslova je podskup [Noto Sans Regular](https://github.com/notofonts/noto-fonts/blob/ffebf8c1ee449e544955a7e813c54f9b73848eac/hinted/ttf/NotoSans/NotoSans-Regular.ttf) s osnovnim latiničnim znakovima i hrvatskom abecedom. `receipt-font.ts` sadrži Base64 prikaz preimenovanog podskupa kako bi ga postojeći build uključio u poslužitelj. Licenca je u [OFL-Noto-Sans.txt](OFL-Noto-Sans.txt).

## Što ne smije uvoziti

Vrijede rubovi iz [karte servera](../../../docs/server-map.md). Generator ne otvara bazu i ne poziva mrežu.
