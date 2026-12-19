# server/teacher-questions

Područje iz [karte servera](../../docs/server-map.md).

## Što radi

Prijedlozi pitanja koja nastavnik može postaviti studentu o radu, bez vanjskog AI-ja i bez plaćanja po radu (PITANJA-ZA-NASTAVNIKA-BEZ-AI, faza 1; odluka vlasnika 18. 12. 2026., Ductus#2074 c.7846530473). Fiksna pravila nad tekstom rada nalaze mjesta vrijedna pitanja: tvrdnju o istraživanjima ili broj bez navoda, apsolutnu tvrdnju, korak zaključivanja, čest pojam bez definicije, pojam koji se prvi put javlja u zaključku i znatno kraće poglavlje. Svako pitanje nosi ključ predloška (`locales/teacher-questions.ts`), citat i mjesto u radu. Pitanje je samo prijedlog: nikad ocjena, oznaka, postotak ni zaključak o autorstvu (PRODUCT §5), i ne čita proces pisanja (pravilo 13).

Rangiranje (`rankCandidates`) uči samo iz broja prihvaćenih i odbijenih prijedloga po vrsti pitanja (Laplaceovo izglađivanje). Tekst rada čita se samo dok se prijedlozi slažu i nigdje se ne čuva. Učenje na stvarnim radovima je RAZ-8 i drži se do pravne osnove.

Dijeljenje na rečenice, svođenje (`foldHr`), riječi i hrvatski korijen dolaze iz `server/text-analysis` (RAZ-2, #1736); pozivatelj ih predaje kao `TextTools` (`splitSentences`, `fold`, `words`, `stem`), pa ovo područje ništa od toga ne duplicira. Pravila čitaju svedeni oblik, pa rad napisan bez dijakritika dobiva ista pitanja. Hrvatske riječi koje pravila traže su podaci u `lexicon-hr.json` (kod poslužitelja ne smije sadržavati slova izvan ASCII-ja). Mjesta pitanja broje kodne točke bloka, kao `origin_segment`. Zapisani oblik pojma uparuje se sa svedenom riječi po zapisanim riječima (slova, brojke i kombinirajući znakovi), pa i tekst u obliku NFD zadržava pojam cijelim; `text-analysis.test.ts` to provjerava sa stvarnim alatima. Granica `limit` ili `perKind` koja nije cijeli broj (NaN, razlomak, beskonačno) uzima se kao zadana, nikad kao neograničena.

## Tko ga zove

Još nitko. Ruta i spajanje s ulogama rečenica dolaze s RAZ-5 (`http`).

## Koje podatke dira

Ništa trajno. Blokovi teksta rada postoje samo tijekom poziva; brojeve prihvaćanja i odbijanja daje pozivatelj.

## Što izvozi

`findCandidates`, `rankCandidates`, `recordChoice`, `acceptance`, `quoteOf`, `QUESTION_KINDS`, konstante (`MAX_QUOTE`, `MAX_TERMS`, `DEFAULT_LIMIT`, `DEFAULT_PER_KIND`) i tipove (`QuestionCandidate`, `QuestionKind`, `QuestionAnchor`, `QuestionParams`, `Feedback`, `KindFeedback`, `TextTools`, `Sentence`, `WorkBlock`).

## Što ne smije uvoziti

Nijedno drugo područje (`docs/server-map.md` §2): pravila su čista, a alate za tekst predaje pozivatelj.
