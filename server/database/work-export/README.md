# server/database/work-export

Izvor izvoza DOCX-a jednog rada (SRV-1310, plan M8.4): jedna spremljena verzija s točnim bajtovima teksta, za vlasnika rada i nastavnika zadatka.

## Što radi

Zove `app.read_work_export` pod `withActor`. Pristup odlučuje baza istim odnosom kao `app.read_work_versions` (`collaboration.document_scope` i `actor_role`): tuđi, nepoznat i neispravan rad te nepoznata verzija daju isti odgovor `not_found` (C-23). Verzije se režu na predanoj reviziji. Čitanje nastavnika upisuje redak dnevnika pristupa u istoj transakciji. Redak se provjerava prije izlaska iz mape.

`createWorkExportFormatReader` (LEKTA-IZVOZ-VERZIJE, DAN-1677) daje pravila fakulteta po kojima se verzija oblikuje. Zove se prije čitanja teksta i pamti predaju koju izvoz slijedi (`app.work_export_rules`): zadnju predaju tražene verzije, i kad je vraćena, povučena ili zamijenjena, a inače onu koja vrijedi. Funkcija koju vrati zove se nakon teksta. Ona baca grešku, a ruta odgovara 503, kad se predaja u međuvremenu promijenila i kad predaja nema zapis pravila. Bez predaje vrijede trenutačna pravila (`app.work_export_format`).

Isti čitač daje i **stil navoda** (LEKTA-IZVOZ-STIL, DAN-1678), u istoj transakciji i po istoj predaji, pa stil i pravila nikad ne dolaze iz dviju predaja. Stil čita `readExportCitationStyle` (`server/database/settings/citation-style.ts`): nastavnik i mentor po radu, student po svojem zadatku, a drugi član tima po zapisu zajedničkog dokumenta. Predaja bez stila i svako drugo prazno čitanje je greška, dakle 503, nikad zamjenski stil. FPZG zamjenjuje samo oznaku koju ovaj kod još ne poznaje.

**Stil fakulteta** (FAK-4-SRV) dolazi sam, bez ičije potvrde: `readChosenStyle` čita što je izabrano (predložak zadatka, zatim postavka ustanove; `app.work_chosen_citation_style`), a bez izbora vrijedi stil koji Lekta ima za profil što ga rad slijedi (`workCitationStyleOf` u `server/domain/lekta`). Fakultet bez stila u Lekti nema ga ni ovdje, nikad `fpzg`. Dok nijedan potvrđen izvor ne imenuje stil (`confirmed: false`), stil bira student: `createWorkCitationStyleWriter` (ruta `work.citation-style.put`) sprema izbor funkcijom `app.set_work_citation_style`, a čitanje ga vraća kao `{ id: null, family: <izbor>, confirmed: false }`. Baza odlučuje tko smije birati i odbija predani rad te rad kojem stil daje predložak ili postavka; izbor protiv potvrđenog stila iz Lekte poslužitelj poništava u istoj transakciji. Potvrđen stil uvijek ide ispred izbora. Predani rad zadržava stil iz trenutka predaje. Isti odgovor daju `createWorkFacultyStyleReader` (ruta `work.citation-style.get`, bez teksta i bez dnevnika) i polje `WorkExportFormat.workCitationStyle`; datoteke se ispisuju u `citationStyle`. Potvrđen stil iz Lekte ili, gdje potvrđenog nema, studentov izbor (bez izbora predloška ili postavke) zamjenjuje ga svojom obitelji, a za potvrđen `citationSpec` imenuje Lektin paket po kojem se piše popis literature; predani rad to dobiva tek od verzije ispisa `FACULTY_STYLE_SINCE`, koju poslužitelj još ne zapisuje.

Isti čitač provjerava i **inačicu ispisa** te predaje (LEKTA-INACICA-ISPISA, DAN-1684): `app.work_export_print_version`, u istoj transakciji i za istu predaju. Predaja od prije zapisa čita se kao inačica 1. Inačica koju ovaj kod ne zna ispisati i predaja s oznakom 0 daju grešku, dakle 503; nikad se ne ispisuju drugom inačicom. Rad bez predaje ispisuje se inačicom koju poslužitelj trenutačno bilježi (`RECORDED_PRINT_VERSION`). Čitač inačicu i vraća (`WorkExportFormat.printVersion`), a rute je predaju u `pageSetupOf`.

Isti čitač vraća i **naslov i mentora** za polja u tekstu (ED-POB-132, `WorkExportFormat.fields`): `app.work_export_print_fields`, u istoj transakciji i za istu predaju. Naslov je odobrena tema, a bez nje naslov zadatka; mentor je mentor rada ili nositelj kolegija. Predaja zadržava temu, inačicu zadatka i nositelja iz svojeg trenutka, a ime osobe je sadašnje jer se povijest imena ne vodi. Osoba bez imena daje `mentor: null`. Prazno čitanje je greška, dakle 503. Student i nastavnik dobivaju isto.

`createWorkExportRulesStateReader` zove `app.work_export_rules_state` i kaže jesu li ta pravila poznata: `in_force`, `found` ili `not_recorded`. Pristup je isti kao za izvoz, uključujući vježbu i verzije nakon predaje, ali se otvaranje ne zapisuje jer tekst ne izlazi. Odgovor izvan tog popisa je greška, nikad stanje. Isto stanje i isti čitač pravila koristi `work.page-shape.get` (oblik lista u reprodukciji, isti studentu i nastavniku).

## Tko ga zove

`server/http/work-export` i `server/http/export` (PDF: pravila za sve čitatelje, a tekst za nastavnika kroz `readWorkExport`, DAN-1683), s tokenom sesije iz kolačića.

## Koje podatke dira

Čita `evidence.document_checkpoint` kroz pomoćnu funkciju uloge evidence, izvršivu samo za ulogu identiteta. Piše samo jedno: citatni stil koji je student izabrao za svoj rad, kroz `app.set_work_citation_style`.

## Što izvozi

`createWorkExportReader`, `sourceOf`, `createWorkExportFormatReader`, `createWorkExportRulesStateReader`, `createWorkFacultyStyleReader`, `createWorkCitationStyleWriter`, `WorkExportFormat` i tipove iz `index.ts`.

## Što ne smije uvoziti

Vrijede rubovi iz [karte servera](../../../docs/server-map.md).
