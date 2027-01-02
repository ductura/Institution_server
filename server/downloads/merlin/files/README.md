# server/downloads/merlin/files

Datoteke predanog rada u paketu za Merlin (SRV-1109, Val 11, N-18, C-16) u području [preuzimanja](../../README.md).

## Što radi

`renderWorkFiles` iz dokumenta predane revizije izrađuje DOCX (izvoz iz `../../export`) i PDF s istim blokovima. Znak bez glifa u PDF-u se ispisuje kao „?”; slovo upisano s odvojenom kvačicom ispisuje se kao jedno slovo. Isti dokument, ime i natpisi daju iste bajtove, pa je otisak na popisu otisak datoteke u paketu. Dokument v1 do v3 ima samo blokove i tekst koje izvoz v4 čita jednako.

**Navodi i bilješke** (DAN-1678): obje datoteke ispisuju navode i popis literature u stilu predaje čiji je to tekst. DOCX ima prave fusnote. PDF nema fusnote na stranici: u tekstu je povišen broj, a bilješke su na kraju pod „Bilješke”, istim redom i tekstom kao u DOCX-u. To vrijedi i za studentove fusnote i za navode u stilu `fusnote`.

**Rad v5** (V5-IZVOZ): PDF ispisuje poravnanje i uvlaku odlomka, i u okviru, a preko precrtanog teksta povlači crtu, da se ne čita kao važeći. Zadnji redak obostrano poravnatog odlomka ostaje svoje širine. Radovi v1 do v4 bez tablice daju iste bajtove kao prije.

**Tablica** (`table.ts`): PDF crta stupce istih širina kao DOCX, spojene ćelije, boje i istu mrežu crta. Dugačka tablica nastavlja se na sljedećoj stranici s ponovljenim zaglavljem, natpis ostaje uz prve retke, a izvor uz zadnji. Redak se ne dijeli ako stane na stranicu; viši od stranice dijeli se između redaka teksta, pa se tekst nikad ne reže. Tekst ćelije stoji u datoteci u cjelini, i kad je spojena preko više redaka, pa ga program koji čita PDF ne dobiva isprepletenog. Ako riječ ne stane u stupac, slova cijele tablice smanjuju se s 11 do najviše 7 pt; riječ koja ni tada ne stane prelama se. Tablica na ležećoj stranici ima ležeću stranicu i u PDF-u. Zaglavlje nije podebljano, jer PDF nosi samo jedno pismo.

**Dugačak rad** (`MAX_PAGES`): gotova se stranica odmah sažima, a izrada teče u malim koracima (`steps.ts`) i između njih propušta druge zahtjeve, i unutar jednog odlomka ili tablice. Proces izrađuje jedan po jedan rad. PDF ima najviše 2000 stranica; za dulji rad PDF nosi samo ime, naslov i poruku da je cijeli rad u Word datoteci istog naziva (`tooLong` u `locales/merlin.ts`), a DOCX ostaje cijeli. Kraći rad daje iste bajtove kao prije.

**Pismo PDF-a** (`document-font.ts`) je podskup [Noto Sans Regular](https://github.com/notofonts/noto-fonts/blob/ffebf8c1ee449e544955a7e813c54f9b73848eac/hinted/ttf/NotoSans/NotoSans-Regular.ttf), preimenovan u Ductura Document Sans: latinica europskih jezika (U+0020 do U+017F, U+0218 do U+021B, U+1E80 do U+1E85, U+1E9E), grčki i ćirilica (U+0370 do U+03FF, U+0400 do U+045F, U+0490, U+0491), navodnici, crtice, trotočje, €, №, ™, ±, × i ÷. Matematički znakovi i strelice (−, ≤, ≥, ≠, ≈, √, ∑, ∞, → i srodni) dodani su iz Noto Sans Math, a oznake popisa (◦, ▪, ●, ■, □, ✓, ☐, ☑) iz Noto Sans Symbols 2, iz istog commita. Složen je alatima `pyftsubset` i `fontTools.merge` bez OpenType tablica. Licenca je u [OFL-Noto-Sans.txt](../../receipt-pdf/OFL-Noto-Sans.txt). Istim pismom piše i potvrda predaje koja ima naslove; starija potvrda zadržava svoje.

`fileBaseName` daje ASCII naziv `prezime-ime-<8 heksadecimalnih znamenki oznake studenta>` (hrvatska slova se preslikavaju, sve ostalo postaje „-”); bez para imena `student-<…>`. Kad bi dva studenta dobila isti naziv, popis za oba traži cijelu oznaku (32 znamenke). `sha256Hex` je otisak bajtova. Riječ šira od retka PDF-a prelama se po znakovima.

Tekst predane revizije čita port `server/database/submitted-works` (`app.fast_path_works` pod `withActor`, migracija 20261027200000): baza odlučuje tko dobiva retke (nastavnik zadatka, C-23), daje par imena i tekst kontrolne točke na reviziji koju drži prozor nastavnika i u istoj transakciji upisuje otvaranje svakog teksta u dnevnik pristupa. Poslije teksta isti port čita minutu i stil navoda predaje te revizije.

## Tko ga zove

`../roster`.

## Koje podatke dira

Samo svoj ulaz. Ne otvara bazu, pohranu ni mrežu.

## Što izvozi

`renderWorkFiles`, `renderWorkPdf`, `exportModelOf`, `fileBaseName`, `sha256Hex` i tipove iz `index.ts`.

## Što ne smije uvoziti

Vrijede rubovi iz [karte servera](../../../../docs/server-map.md): `domain` kroz `index.ts`.

## Otvorene stavke

Otvaranje se u dnevnik pristupa upisuje s površinom `fast_path`; zasebna površina za izvoz traži migraciju (traka S-B). Prozor P-03 brzog puta drži reviziju 5 minuta: predaja nakon otvaranja prozora daje 503 dok prozor ne istekne.
