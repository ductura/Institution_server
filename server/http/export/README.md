# server/http/export

## Što radi

`GET /api/v1/assignments/{assignmentId}/works/{documentId}/export/pdf` iz predane ili zadnje objavljene revizije sastavlja privatni izvoz, s otiskom PDF-a. Obični PDF uključuje pripadni DOCX i ključ hrvatske obavijesti o formatu.

`POST /api/v1/student/submissions/{submissionId}/package-link` i `GET .../package/{kind}` (`submission-package.ts`, SRV-1807): vlasnik predaje traži poveznicu od 24 sata na izvozni paket (`package`) ili na potvrdu za referadu (`referada`, PDF bez teksta rada) i preuzima kroz nju. Poveznica je vezana uz sesiju koja ju je tražila; tuđa predaja, nepoznata, kriva vrsta ili kriva poveznica daju isti 404, istekla 410. PDF potvrde nosi vezani kod potvrde, pročitan pod istom sesijom kao u `student.receipt-pdf.get` i samo dok je ta predaja živa predaja zadatka. Povučena predaja i predaja studenta koji više nije u kolegiju dobivaju PDF bez koda, kao prije Dizajna 1.1. Neuspjelo čitanje daje 503 (`server/http/submission-confirmation-code.ts`).

`GET .../export/pdf/with-uncited?uncited=all|<id>,<id>` (ED-POB-106) daje isti PDF, a u popis literature dodaje i odabrane izvore koje rad ne navodi. Prava i čitanje su isti. Neispravan izbor daje 422 prije čitanja rada, a izvor kojeg u radu nema 422 tek nakon provjere prava.

`GET .../export/pdf/choice?highlights=keep|none&uncited=...` (ED-POB-115) daje isti PDF s bojama markera ili bez njih. Prava i čitanje su isti; neispravan izbor daje 422 prije čitanja rada.

ED-NOV-21-SRV. Sve tri rute na uspješnom odgovoru mogu poslati neobvezno zaglavlje `X-Export-Filename`. Vrijednost je `encodeURIComponent` cijelog naziva s nastavkom `.pdf`. Isti token i identifikator rada moraju potvrditi vlasnika kroz `createWorkFileNameReader`. Naslov se uzima iz polja ispisa tog izvoza, a naziv slaže `exportFileName` kao za Word i ODT. Ostali čitatelji i izvoz bez potvrđenih podataka dobivaju `rad.pdf`. Odgovor se ne sprema u predmemoriju. Ako zaglavlje nedostaje ili je neispravno, klijent može preuzeti datoteku kao `rad.pdf`.

Tijelo zadržava `filename: "rad.pdf"`, iste bajtove i otisak. U `SuccessSpec.headers` navode se zaglavlja koja klijent zahtijeva i koja svaki uspješni vektor mora sadržavati (`server/contracts/vectors.ts`). Ova naznaka nije uvjet za čitanje ili preuzimanje. Postojeći vektori bez nje i dalje predstavljaju valjan odgovor. Test `work-pdf.integration.test.ts` provjerava stvarna HTTP zaglavlja i nepromijenjeno tijelo.

Kad je PDF nastao iz predanog teksta, sve tri rute nakon izrade spremaju njegov SHA-256 (`app.record_issued_work_file`, R-94) da ga `work.submitted-file.get` poslije prepozna. Neuspjeh zapisa javlja se u dnevnik, a preuzimanje svejedno uspijeva.

## Tko ga zove

Vlasnik rada, aktivni mentor rada ili nastavnik zadatka. Za vlasnika i mentora u istoj naredbi postojeći RPC-i utvrđuju pripadnost dokumenta zadatku i ovlast, zatim čitaju predanu ili zadnju objavljenu reviziju. Mentorovo čitanje koristi postojeći zapis pristupa.

Nastavnik zadatka (DAN-1683) dobiva PDF točno onda kad dobiva i Word: tekst, krug čitatelja i zapis pristupa daje ista funkcija `app.read_work_export`. Prije nje `app.origin_work_access` potvrdi da rad pripada zadatku iz adrese. Rad drugog zadatka zato dobiva 404 prije čitanja teksta i bez zapisa. Ime studenta nikad nije na nastavnikovu PDF-u, kao ni u Wordu. Suradnik u timu koji nije nositelj zajedničkog dokumenta ostaje na studentovu putu i ovdje ne dobiva PDF.

## Koje podatke dira

U memoriji drži reviziju dokumenta, podatke naslovnice i datoteke izvoza. Naslovnica koristi naziv ustanove, naziv zadatka, dostupno ime studenta i autorska polja dokumenta. Tek nakon uspješnog čitanja rada isti korisnik čita profil toga rada. Format se izvodi iz istih pravila fakulteta kao u izvozu DOCX-a. Bez profila ostaje A4. Verzija v5 prolazi istu provjeru sadržaja i otiska kao ranije verzije. Isti se DOCX koristi za pretvorbu i isporuku uz obični PDF.

Nakon provjere prava i čitanja teksta, pregled koristi isti profil rada kao izvoz DOCX-a. Vlasnik, aktivni mentor i nastavnik zadatka dobivaju ista pravila numeriranja. Prazan naslov Sadržaj u dokumentu generira poveznice i brojeve stranica. Ručno popunjen sadržaj ostaje očuvan.

## Što izvozi

`createWorkPdfRouteFor`, `createWorkPdfWithUncitedRouteFor`, `createSubmissionPackageRoutes`, `createSubmissionPackageRoutesFor`. `DUCTURA_PDF_RENDERER_ORIGIN` određuje lokalni, izolirani pretvornik. U njegovoj odsutnosti ovlašten zahtjev dobiva 503. D-253 ograničava veraPDF na CI, pa izravan HTTP izvoz vraća obični PDF.

## Što ne smije uvoziti

Vrijede rubovi za HTTP iz [karte servera](../../../docs/server-map.md).
