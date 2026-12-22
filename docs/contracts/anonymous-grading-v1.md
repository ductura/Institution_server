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
- Potvrda predaje, prilog istraživanja, crteži, razgovor o izjavi i reprodukcija tijeka pisanja zatvoreni su do otkrivanja.
- Slika u tekstu rada ostaje čitljiva, ali se šalje bez naziva datoteke, bez opisa koji je autor upisao u datoteku i bez metapodataka datoteke. `attachmentSha256` i `byteSize` u odgovoru opisuju poslane bajtove, pa se mogu razlikovati od vrijednosti u bloku slike dokumenta. Klijent zbog te razlike ne smije sliku prikazati kao nedostupnu.
- Student svoj rad uvijek vidi cijel.

## Poznate granice

- **Slobodan tekst.** Tekst rada, natpis pod slikom, tekst nacrtan na slici i nazivi elemenata u SVG-u ostaju kakve je autor napisao, pa mogu sadržavati ime.
- **Vrijeme zadnje promjene.** `lastChangeAt` i `lastActivityAt` zasad ostaju točni. Tko iz drugog izvora zna kad je netko pisao, može to povezati s radom.
- **Okolnosti rada.** Neuobičajen produljeni rok, verzija zadatka, oblik izjave i skup njezinih pitanja mogu izdvojiti malu skupinu radova.
- **Ono što je već viđeno.** Id-ovi i imena koje je nastavnik vidio prije skrivanja ostaju mu poznati.
- **Osvrt (`reflection`).** Nije dio zadržanog oblika izjave i ne šalje se dok su imena skrivena.
