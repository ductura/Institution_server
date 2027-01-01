# server/downloads/student-data-export

Posao izvoza podataka studenta (SRV-1308; plan M10.5; D-271 MQ02), nad bazom iz SRV-1307, i radnik koji ga izvodi (PRAVO-IZVOZ-STUDENT). Mapa je premještena iz `server/privacy` (kopirana mapa izvan karte, koju `http` ne smije uvoziti) u područje `downloads`, uz pakete potvrde i ZIP-a koje već koristi.

## Što radi

`runStudentDataExportPass` za svaki odobreni izvoz, od najstarijeg: pročita sadržaj osobe (port workera), složi paket (`buildStudentDataExportPackage`), spremi ga kroz port pohrane, stvori jednokratni token od 32 slučajna bajta, označi izvoz spremnim sa SHA-256 tokena (sam token se nikad ne sprema) i preda token portu dostave. Paket se sprema prije nego što izvoz postane spreman, pa spremna poveznica uvijek ima paket; pad između ostavlja izvoz odobrenim i sljedeći prolaz zapiše iste bajtove. Na kraju prolaza istječu poveznice starije od 24 sata. Jedan neuspjeli izvoz ne zaustavlja ostale; prolaz javlja samo zatvorene razloge, nikad id, token ni sadržaj.

`buildStudentDataExportPackage` slaže deterministički ZIP (`writeZip`: spremljeni unosi, fiksno vrijeme, imena u fiksnom redu): isti sadržaj, ishodište i oznake daju iste bajtove.

| Datoteka                                    | Sadržaj                                                                                                           |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `manifest.json`                             | format, popis predaja i svaka datoteka sa SHA-256                                                                 |
| `predaje/NNN-<predaja>/predani-tekst.json`  | točan predani tekst (`.txt` kad tekst nije JSON objekt)                                                           |
| `predaje/NNN-<predaja>/potvrda-predaje.pdf` | PDF potvrde predaje istim crtačem i s istim kodom potvrde kao studentova potvrda; nema ga dok potvrda čeka potpis |
| `biljeske.json`                             | studentove bilješke uz predaje                                                                                    |
| `dnevnik-pristupa.json`                     | tko je otvarao studentove radove, po danima Europe/Zagreb (isti model kao S-42, bez zbrajanja)                    |

`createStudentDataExportJobWorker` (`worker.ts`) svakih `intervalMs` (zadano minuta):

- uz kanal dostave, ishodište ustanove i pohranu izvodi jedan prolaz posla;
- bez ijednog od njih ne priprema nijedan izvoz (poveznica koju nitko ne može predati samo bi istekla, a osoba bi morala tražiti ponovno), ali i dalje pušta da istekne poveznica starija od 24 sata i piše `worker.student_data_export.not_configured` s imenima onoga što nedostaje (`delivery`, `origin`, `storage`), nikad vrijednost;
- zatim, uz pohranu, briše svaki paket napisan prije 24 sata (ugovor export-recipient-v1 §6, C7 i C8: paket ima svoj rok bez obzira na to je li poveznica iskorištena, a njegovo brisanje ne produžuje poveznicu).

Svaki prolaz piše jedan zapis (`worker.student_data_export.pass`) samo s brojevima i zatvorenim razlozima, nikad id izvoza, token ni sadržaj.

## Vlastiti izvoz svih radova (NF-S-IZVOZ-SVE-SRV)

Student sam traži paket svih svojih radova (`POST /api/v1/student/data-exports`). Web proces napravi token poveznice i vrati ga samo u odgovoru; baza čuva samo njegov SHA-256, a izvoz je odmah odobren (identitet je sesija AAI@EduHr). `runOwnStudentDataExportPass` (`own-job.ts`) za svaki odobreni vlastiti izvoz pročita radove, složi paket (`buildOwnWorksPackage`, `own-package.ts`), spremi ga u istu pohranu i označi izvoz spremnim; kanal dostave ne treba jer student poveznicu već ima. Radnik ga izvodi uz ishodište i pohranu i kad kanal dostave nije postavljen.

Paket: za svaku predaju predani tekst, DOCX, PDF kad je pretvarač postavljen (`DUCTURA_PDF_RENDERER_ORIGIN`), prenosivi zapis (isti bajtovi kao `student.portable-record.get`, s potpisom koji se provjerava ključevima iz `kljucevi-potvrda.json`), izjava i napomene; za rad koji nije predan zadnja verzija spremljena na poslužitelju i potvrde odsječaka. Predaja zajedničkog dokumenta tima ulazi samo ako je nastala dok je osoba bila član tima, jednako kao u paketu koji traži referada (C-23); dobivaju je svi članovi, ne samo nositelj dokumenta. Ništa u paketu ne tvrdi tko je tekst napisao ni koliko se koja verzija promijenila (PRODUCT §5 pravila 7 i 9, §9). Što nedostaje (npr. PDF bez pretvarača, potvrda koja čeka potpis) piše u `manifest.json` kao praznina. Vlastiti izvoz koji worker ne složi u roku od sata (nema ishodišta ili pohrane, paket se stalno odbija, worker ne radi) istječe: u koraku isteka workera i na početku svakog novog zahtjeva za tu osobu (vlastitog i referadinog), pa nikad trajno ne drži otvoren izvoz.

Word i PDF ispisuju navode i popis literature u stilu rada, kao i izvoz samog rada (NOVO-7, DAN-1679): predaja u stilu iz trenutka predaje, zadnja verzija nepredanog rada u sadašnjem. Predaja s inačicom ispisa koju poslužitelj ne poznaje (DAN-1684) nema Word ni PDF, samo točan tekst; manifest tada ima prazninu `print_version_unknown`, a `procitaj-me.txt` rečenicu uz taj rad.

Uz to paket sadrži sve što je student dodao u rad (TEH-140, `own-contents.ts`), u mapi rada:

| Mapa                 | Sadržaj                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `slike/`             | slike u tekstu                                                                                                                    |
| `crtezi/`            | svaka verzija svakog crteža i njezin prikaz kad je izvornik DWG ili DXF                                                           |
| `prilozi/`           | istraživački prilozi; sve verzije njihova opisa su u manifestu                                                                    |
| `povijest/`          | tekst svake spremljene verzije i `popis.json`: broj, vrijeme do minute, otisak, naziv, iz koje je verzije vraćena i je li predana |
| `ostali-prilozi/NNN` | u korijenu paketa: iste mape za zadatak čiji tekst osoba nema među radovima (`filesWithoutWork` u manifestu)                      |

- Imena datoteka u paketu složena su od rednog broja; izvorno ime piše samo u manifestu.
- Bajtovi se čitaju iz iste pohrane u koju ih je web proces zapisao i ulaze samo ako im otisak odgovara zapisanom. Inače datoteka ima `file: null` i razlog u `gap`: `missing` (nema je u pohrani), `changed` (otisak nije isti), `over_limit` (preko granice paketa).
- Granica je 256 MiB datoteka i 64 MiB tekstova povijesti po paketu. Kad se prijeđe, izostaju najstarije verzije crteža, a u povijesti neoznačene verzije od najstarije; popis ostaje cijeli.
- Povijest zajedničkog rada tima nije u paketu jer sadrži i tekst drugih članova: `history` je `null`, uz prazninu `history_of_shared_work`.

Oblik paketa je `ductura-own-works-export-v3`. Zajednički rad (`sharedWork` u manifestu) nosi zajednički tekst i vlastiti doprinos osobe koja izvozi (IST-3):

- `evidencija.json` u mapi rada je lanac odsječaka redom. Vlastiti odsječak ima otisak i potvrdu; odsječak drugog člana samo otisak i `otherMember: true`, bez vremena, broja događaja i sesije. Lanac bivšeg člana završava zadnjim vlastitim odsječkom ili zadnjim odsječkom predaje koju ima, što je kasnije. Vlastiti odsječci ostaju mu i kad nema nijedne predaje, bez zajedničkog teksta; isto vrijedi za sve članove kad se timovi na zadatku isključe.
- Praznine u manifestu: `segments_of_other_members` (lanac ima odsječke drugih članova), `declaration_of_other_member` (izjavu je potvrdio drugi član), `shared_text_not_included` (rad nema predaje osobe, a zajednički tekst nije u paketu), `submission_without_this_person` (rad ima predaju nastalu dok osoba nije bila član, pa je nema u paketu).
- Lanac se provjerava bez mreže: `scripts/evidence-verify` s `--own-evidence evidencija.json --keys kljucevi-potvrda.json`. Odsječci drugih članova nisu kvar. Paketi starijeg oblika ostaju kakvi jesu.

## Tko ga zove

Proces radnika: sastavljač `server/http/worker-composition.ts` (`createWorkerProcess`, šesti radnik `studentDataExport`) gradi radnika nad portom baze radnika (`createStudentDataExportWorker`), pohranom iz `DUCTURA_STUDENT_DATA_EXPORT_DIRECTORY` (lokalno `.local/student-data-exports`; ista mapa iz koje web proces poslužuje preuzimanje), ishodištem `APP_ORIGIN` (ulaz `server/worker-main.ts` ga čita kroz `server/config`; neispravna vrijednost odbija pokretanje) i oznakama PDF-a potvrde iz `server/http/receipt-pdf.ts`. Preuzimanje poslužuje `server/http/student-data-export`.

## Koje podatke dira

Samo kroz portove: čitanje workera (`server/database/student-data-export`, `app.worker_student_data_export_*`, uz kod potvrde iz `app.worker_student_data_export_confirmation_codes`), pohranu paketa i dostavu poveznice. Sat, mrežu ni bazu ne otvara sam.

## Otvorene stavke

- Kanal dostave poveznice nije odlučen. D-271 MQ02 kaže da poveznicu predaje referada, ali nijedna ruta ni pohrana ne vodi token do referade (token se nikad ne sprema), a e-pošta (P-17, NZ-9) je zadržana do nakon pilota. Do odluke sastavljač nema kanal (`deliverStudentDataExportLink` nije postavljen), pa radnik ne priprema izvoze; odobreni izvozi čekaju u stanju `approved`. Kanal se spaja jednom opcijom sastavljača.
- Web proces i radnik moraju dijeliti istu mapu paketa (`DUCTURA_STUDENT_DATA_EXPORT_DIRECTORY`) i istu mapu učitanih datoteka (`DUCTURA_ATTACHMENT_DIRECTORY`); u produkciji to postavlja vlasnik pri deployu. Bez druge paket nastaje, ali svaka učitana datoteka ima prazninu `missing`.
