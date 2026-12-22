# server/downloads/merlin/files

Datoteke predanog rada u paketu za Merlin (SRV-1109, Val 11, N-18, C-16) u području [preuzimanja](../../README.md).

## Što radi

`renderWorkFiles` iz dokumenta predane revizije izrađuje DOCX (izvoz iz `../../export`) i PDF s istim blokovima (ugrađeni podskup Noto Sans iz `../../receipt-pdf`; znak bez glifa ispisuje se kao „?”). Isti dokument, ime i natpisi daju iste bajtove, pa je otisak na popisu otisak datoteke u paketu. Dokument v1 do v3 ima samo blokove i tekst koje izvoz v4 čita jednako; navodi, fusnote i unakrsne poveznice ne ispisuju znakove, kao u izvozu v4.

`renderNoticeFiles` izrađuje PDF i DOCX obavijesti za predani rad od kojeg se ne mogu izraditi PDF i DOCX: slajdovi i proračunska tablica (`noticeKindOf` bira vrstu iz dokumenta) te tekst čiju datoteku nije bilo moguće izraditi (`notMade`: novija shema, nečitljiv dokument, neuspjela izrada). Prva rečenica uvijek kaže da datoteka nije predani rad. Za slajdove i tablicu zatim slijede vrsta rada i mjesto gdje se rad čita; za `notMade` samo da datoteku nije bilo moguće izraditi i da se treba javiti podršci, bez vrste rada. O studentu ne piše ništa. Naziv takve datoteke počinje s `nema-datoteke-` (`notice.fileNamePrefix`), a otisak na popisu je otisak same obavijesti. Tekstovi su u `locales/merlin.ts`.

`fileBaseName` daje ASCII naziv `prezime-ime-<8 heksadecimalnih znamenki oznake studenta>` (hrvatska slova se preslikavaju, sve ostalo postaje „-”); bez para imena `student-<…>`. Kad bi dva studenta dobila isti naziv, popis za oba traži cijelu oznaku (32 znamenke). `sha256Hex` je otisak bajtova. Riječ šira od retka PDF-a prelama se po znakovima.

Tekst predane revizije čita port `server/database/submitted-works` (`app.fast_path_works` pod `withActor`, migracija 20261027200000): baza odlučuje tko dobiva retke (nastavnik zadatka, C-23), daje par imena i tekst kontrolne točke na reviziji koju drži prozor nastavnika i u istoj transakciji upisuje otvaranje svakog teksta u dnevnik pristupa.

## Tko ga zove

`../roster`.

## Koje podatke dira

Samo svoj ulaz. Ne otvara bazu, pohranu ni mrežu.

## Što izvozi

`renderWorkFiles`, `renderNoticeFiles`, `noticeKindOf`, `renderWorkPdf`, `exportModelOf`, `fileBaseName`, `sha256Hex` i tipove iz `index.ts`.

## Što ne smije uvoziti

Vrijede rubovi iz [karte servera](../../../../docs/server-map.md): `domain` kroz `index.ts`.

## Otvorene stavke

Otvaranje se u dnevnik pristupa upisuje s površinom `fast_path`; zasebna površina za izvoz traži migraciju (traka S-B). Prozor P-03 brzog puta drži reviziju 5 minuta: predaja nakon otvaranja prozora daje 503 dok prozor ne istekne.
