# Anonimno ocjenjivanje: što nastavnik vidi (v1)

Dok su imena jednog zadatka skrivena, nastavnik otvara i ocjenjuje radove bez podatka čiji su. Otkrivanje imena je konačno; uvjete drži [port anonimnog ocjenjivanja](../../server/database/anonymous-grading/README.md).

## Pravilo

- Umjesto id-a studenta i id-a rada odgovor nosi neprozirnu oznaku. Oznaka vrijedi samo u svojem zadatku, a novo uključivanje daje nove. Klijent je ne tumači i ne sprema trajno.
- Id koji nije važeća oznaka dobiva isti 404 kao nepostojeći.
- Popis radova poredan je po oznaci. Klijent se ne oslanja na redoslijed.
- Obavijest o radu nosi istu oznaku kao popis radova. Kad obavijest ne bi smjela pokazati na koji se rad odnosi, `studentId` je id same obavijesti.
- Izvoz stanja zadatka i kolegija poredan je po oznaci i izostavlja vrijeme predaje, odnos prema roku i produljenje.
- Izvoz rada (DOCX, ODT, PPTX, PDF, tablice) prima oznaku. PDF s naslovnicom nastavniku nema ime studenta.
- Slanje ocjene platformi (LTI) i izvoz ocjena zadatka u ISVU rade s imenima, pa su do otkrivanja 404. Završne ocjene kolegija izvoze se neovisno o tome.
- Popis zahtjeva za brisanje ne sadrži rad koji administrator ustanove kao nastavnik zadatka vidi pod oznakom.
- Potvrda predaje i izjava imaju zadržani oblik (`teacher.submission-receipt-second.get`, `teacher.declaration-fourth.get`). On nosi samo popisana polja: bez koda potvrde, sažetaka, trajnih id-ova i točnih vremena. Povijest predaje (`teacher.submission-history-second.get`) nema točna vremena, a `receipt` je `null`. Treća verzija (`teacher.submission-history-third.get`) uz to u svakom događaju nosi `submissionId`: oznaku predaje, istu kao u `teacher.work-submission-citation-styles.get` i `work.submission-acceptance.get`, pa se krug može povezati s njima. Ranije verzije tih ruta odgovaraju 503, i kad predaje ili izjave nema.
- Verzija aplikacije koja je zaprimila predaju (`apiVersion`, `componentsSha256` u `teacher.work-submission-citation-styles.get`) je `null`, jer bi suzila razdoblje predaje.
- PDF potvrde i kod potvrde su 404. ZIP radova nema potvrda, a nazivi datoteka nose oznaku.
- Popis za Merlin (`teacher.merlin-roster-second.get`) nema ime, vrijeme predaje ni odnos prema roku, a u CSV-u su te ćelije prazne. Prva verzija odgovara 503.
- Dnevnik pristupa uz rad koji ide pod oznakom nema vlasnika (`work.owner` je `null`).
- Prilog istraživanja, crteži, razgovor o izjavi i reprodukcija tijeka pisanja zatvoreni su do otkrivanja.
- Slika u tekstu rada ostaje čitljiva, ali se šalje bez naziva datoteke, bez opisa koji je autor upisao u datoteku i bez metapodataka datoteke. `attachmentSha256` i `byteSize` u odgovoru opisuju poslane bajtove, pa se mogu razlikovati od vrijednosti u bloku slike dokumenta. Klijent zbog te razlike ne smije sliku prikazati kao nedostupnu.
- Student svoj rad uvijek vidi cijel.

## Poznate granice

- **Slobodan tekst.** Tekst rada, natpis pod slikom, tekst nacrtan na slici i nazivi elemenata u SVG-u ostaju kakve je autor napisao, pa mogu sadržavati ime.
- **Vrijeme zadnje promjene.** `lastChangeAt` i `lastActivityAt` zasad ostaju točni, a uz spremljenu točku stoji minuta kad je nastala. Tko iz drugog izvora zna kad je netko pisao, može to povezati s radom.
- **Okolnosti rada.** Neuobičajen produljeni rok, verzija zadatka, oblik izjave i skup njezinih pitanja mogu izdvojiti malu skupinu radova.
- **Ono što je već viđeno.** Id-ovi i imena koje je nastavnik vidio prije skrivanja ostaju mu poznati. Skrivanje se može uključiti i nakon što su studenti počeli raditi, do prve predaje. `teacher.anonymous-grading-second.get` zato u `worksStarted` kaže je li ijedan rad započet, pa sučelje prije uključivanja upozorava da nastavnik može prepoznati radove koje je već otvorio.
- **Osvrt (`reflection`).** Nije dio zadržanog oblika izjave i ne šalje se dok su imena skrivena.
