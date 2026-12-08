# PROC-RAZGOVOR-SRV: procjena regulatornog razvrstavanja (C-36)

Kratka procjena za Daniela uz zadatak „Pitanja za razgovor o radu” (Ductus#2064, c.7529236184). Ovo je tehnička procjena pisca, ne pravno mišljenje; konačno razvrstavanje i dokumentaciju potvrđuju vlasnik i pravni savjetnik ili DPO.

## Što funkcija radi

- Nastavnik ili mentor predanog rada zatraži prijedlog 5 do 8 pitanja za kratki usmeni razgovor o argumentima, izvorima i metodi rada.
- Pružatelju ide samo tekst predane verzije i upute iz koda. Ništa iz evidencije procesa pisanja, nikakav identitet.
- Izlaz je nepouzdan prijedlog koji nastavnik uređuje. Ne sprema se; nastavnik sprema samo ono što zadrži, i to student vidi u pripremi razgovora.
- Nema ocjene, bodova, poretka, odluke ni tvrdnje o autorstvu. Pitanja o autorstvu, podrijetlu teksta, AI-ju, prepisivanju, ocjeni i sumnji se odbacuju u kodu.

## Uredba o umjetnoj inteligenciji (EU) 2024/1689

- **Prilog III, točka 3 (obrazovanje)** obuhvaća sustave namijenjene evaluaciji ishoda učenja, određivanju razine obrazovanja i praćenju ili otkrivanju nedopuštenog ponašanja studenata tijekom ispita. Funkcija nije namijenjena ni za što od toga: ne ocjenjuje, ne razvrstava i ne otkriva ponašanje.
- **Članak 6. stavak 3.**: i kad bi se funkcija smatrala dijelom područja iz Priloga III, odstupanje vjerojatno vrijedi jer sustav obavlja usku pripremnu zadaću (prijedlog pitanja), ne zamjenjuje ljudsku procjenu (nastavnik uređuje i odlučuje) i ne izrađuje profil osobe. Uvjet profiliranja nije ispunjen: nema identiteta ni podataka o studentu u ulazu.
- **Rizik razvrstavanja:** ako bi se razgovor o radu u praksi koristio za provjeru autorstva ili kao dio ocjene, svrha bi se mogla tumačiti kao potpora evaluaciji ili otkrivanju nedopuštenog ponašanja. Zato kod i ugovor izričito isključuju pitanja o autorstvu i ocjeni, a zaštite iz C-9, C-32 i C-33 moraju ostati i u sučelju (tekst „prijedlog, ne ocjena”).
- **Članak 6. stavak 4. i članak 49. stavak 2.:** pružatelj koji smatra da sustav iz Priloga III nije visokorizičan dokumentira tu procjenu prije stavljanja u uporabu i registrira sustav u bazi EU-a. Ako se funkcija svrstava u područje Priloga III, ovaj dokument je polazište te dokumentacije.
- **Članak 50. (transparentnost):** nastavnik vidi da je prijedlog generirao Asistent. Preporuka: u WEB-u označiti spremljena pitanja koja potječu iz prijedloga, ili barem obavijestiti studenta (C-3, redak u obavijesti zadatka; vidi niže).
- **Članak 4. (AI pismenost):** ustanova kao korisnik treba nastavnicima dati kratku uputu o ograničenjima prijedloga.

## Zaštita podataka (GDPR)

- Tekst studentskog rada odlazi izvršitelju obrade (pružatelju iz postojećeg adaptera, isti DPA). Svrha je nova u odnosu na Asistenta u čitanju, pa evidenciju obrade i DPIA (`ductura/.github`, `docs/pravo/DPIA-OPENAI.md`) treba dopuniti tom svrhom.
- Zahtjev ide sa `store: false`; pružatelj API podatke po zadanim uvjetima ne koristi za treniranje (C-38). Nulto zadržavanje (ZDR) nije potvrđeno; to je stavka ugovora s pružateljem, ne koda.
- Članak 22. GDPR-a ne primjenjuje se: nema automatizirane odluke sa pravnim ili sličnim učinkom, odlučuje nastavnik.

## Otvoreno za vlasnika

1. Potvrditi razvrstavanje: izvan Priloga III, ili u Prilogu III uz odstupanje iz članka 6. stavka 3. (tada dokumentacija i registracija).
2. Odobriti redak obavijesti zadatka (C-3). Traži novu verziju predloška obavijesti u WEB-u i serveru (`NOTICE_TEMPLATE_VERSION`); prijedlog teksta je u ugovoru `docs/contracts/interview-question-suggestions-v1.md`, odjeljak „Otvoreno”.
3. Dopuna DPIA i evidencije obrade novom svrhom; status ZDR-a kod pružatelja.
4. Hoće li sučelje označavati pitanja nastala iz prijedloga (članak 50., C-35).
