# locales

Tekstovi poruka i sučelja. Kod vraća samo ključ (`messageKey`, `docs/CODE_STYLE.md` §8), a tekst je ovdje.

- `hr.json`: ugniježđeni ključevi, npr. `gate.risk_below_floor`. Danas sadrži poruke razvojnog gatea (`scripts/engineering/risk-floor.ts`) i porta potpisa. Test `server/risk-floor.test.ts` provjerava da svaki ključ greške gatea ima tekst.
- `forbiddenTerms.*`: greške ulaza skenera zabranjenih izraza (`scripts/forbidden-terms/scan.ts`, `messageKey` po `docs/CODE_STYLE.md` §8). Test `scripts/forbidden-terms/scan.test.ts` provjerava da svaki kod greške ima tekst.
- `signing.*`: greške porta potpisa (`server/external/keys/signing-errors.ts`). Test `server/external/keys/signing-errors.test.ts` provjerava da svaki `messageKey` porta ima tekst.
- `email.*`: greške porta e-pošte (`server/external/email/errors.ts`). Test `server/external/email/service.test.ts` provjerava da svaki `messageKey` porta ima tekst.
- `ready.*`: greške ishoda spremnosti (`server/http/ready-outcomes.ts`, DAN-839-3a: red, pohrana, neprepoznat odgovor porta potpisa). Test `server/http/ready-outcomes.test.ts` provjerava da svaki `messageKey` ima tekst i da sekcija `ready` nema drugih ključeva.
- `logCatalog.*`: greške provjere zapisa iz kataloga događaja (`server/log/events/catalog.ts`, S-1K.1). Test `server/log/events/catalog.test.ts` provjerava da svaki `messageKey` provjere ima tekst.
- `clientErrors.*` (u `hr.ts` i `en.ts`): tekstovi kataloga grešaka za preloader koje ugovor servera ne odgovara (429, 502, 504, `session_expired`; `server/http/error-catalog.ts`, DAN-802). Test `server/http/error-catalog.test.ts` provjerava da svaki ključ kataloga ima tekst u oba jezika i da sekcija nema drugih ključeva.
- `trafficSummary.*`: greške prozora zbrojeva prometa (`server/traffic/traffic-summary.ts`, DAN-836-1). Test `server/traffic/traffic-summary.test.ts` provjerava da svaki kod ima tekst i da sekcija nema drugih ključeva.
- `logAnalysis.*`: greške pragova i popisa zapisa analize zapisa (`server/log/analysis/rules.ts`, DAN-1010-1a). Test `server/log/analysis/rules.test.ts` provjerava da svaki kod ima tekst i da sekcija nema drugih ključeva.
- `institutions.*`: greške provjere popisa ustanova (`server/settings/institutions.ts`, DAN-911). Test `server/settings/institutions.test.ts` provjerava da svaki kod ima tekst i da sekcija nema drugih ključeva.
- `openWork.*`: greške porta kojim ruta `evidence/open` otvara rad studenta (`server/database/open-work.ts`, DAN-859). Ruta ih ne šalje (odgovara samo `{status}`); test `server/database/open-work.test.ts` provjerava da svaki `messageKey` ima tekst i da sekcija nema drugih ključeva.
- `enrollment.*`: greške porta upisa u kolegij kodom (`server/database/institution-enrollment.ts`, DAN-853-1b). Ruta ih preslikava u svoje problem kodove; test `server/database/institution-enrollment.test.ts` provjerava da svaki `messageKey` ima tekst i da sekcija nema drugih ključeva.
- `myAccessLog.*`: greške porta studentovog zapisa pristupa (`server/database/my-access-log.ts`, DAN-859-1). Test `server/database/my-access-log.test.ts` provjerava da svaki `messageKey` ima tekst i da sekcija nema drugih ključeva.
- `mySubmissionState.*`: greške porta studentovog stanja predaje i raspona riječi zadatka (`server/database/my-submission-state.ts`, SRV-22). Test `server/database/my-submission-state.test.ts` provjerava da svaki `messageKey` ima tekst i da sekcija nema drugih ključeva.
- `adminSettings.*` (u `hr.ts` i `en.ts`): razlozi koje poslužitelj šalje uz kod na zaslonima administratora (SRV-ADMIN-3, `docs/contracts/admin-settings-v1.md`): `exportAlreadyOpen` uz 409 zahtjeva za izvoz podataka studenta i `retentionPeriod.*` uz stanje roka čuvanja. Ključeve vraćaju `server/contracts/routes/student-data-export.ts` i `server/database/retention-dry-run/index.ts`; sekcija je u `SOURCE_ADDITIONS`.
- `slidesExport.*` (u `hr.ts` i `en.ts`): riječi koje ispisuje `.pptx` slajdova (`server/downloads/export/pptx.ts`, SRV-V13-IZVOZ-PPTX): `slide` uz slajd bez naslova i `presentation` uz prezentaciju bez naslova. Test `server/downloads/export/pptx.test.ts` čita ih iz kataloga; sekcija je u `SOURCE_ADDITIONS`.
- `statusExport.*` (u `hr.ts` i `en.ts`): zaglavlje stupaca, stanje rada i oznake roka u izvozu stanja predaja za nastavnika (CSV i XLSX, `server/http/teacher-submissions/status-export-file.ts`, NF-N-IZVOZ-SRV). Test `server/http/teacher-submissions/status-export-file.test.ts` čita ih iz kataloga; sekcija je u `SOURCE_ADDITIONS`.
- `evidenceExport.*` (u `hr.ts` i `en.ts`): odlomci datoteke `procitaj-me.txt` u studentovu izvozu evidencije (`server/http/portable-record/evidence-export.ts`, NF-S-EVID-IZVOZ-SRV): nije predaja, što potpis pokazuje i ne pokazuje, vrijeme na minutu, sadržaj i provjera. Test `server/http/portable-record/evidence-export.integration.test.ts` ih čita iz kataloga; sekcija je u `SOURCE_ADDITIONS` Podsekcija `evidenceExport.portfolio.*` su riječi portfelja procesa (`server/http/portable-record/process-portfolio.ts`, NF-PORTFELJ): odlomci `procitaj-me.txt`, oznake zapisa, opis za Europass i retci za dodatak diplomi; čita ih `process-portfolio.integration.test.ts`.
- `myDataExport.*` (u `hr.ts` i `en.ts`): razlozi odbijanja zahtjeva za preuzimanje mojih podataka (`alreadyOpen`, `dailyLimit`) i riječi čitljivog HTML-a u paketu (`page.*`, `server/http/my-data-export/package.ts`, POST-SRV-MOJI-PODACI). Paket je uvijek na hrvatskom; sekcija je u `SOURCE_ADDITIONS`.
- `calendarFeed.*` (u `hr.ts` i `en.ts`): riječi stalne veze kalendara studenta (`server/http/calendar-feed.ts`, STU-KALENDAR-VEZA): ime kalendara, naslov događaja (`{title}` je naslov zadatka) i opis roka mentorskog rada. Test `server/http/calendar-feed.integration.test.ts` ih čita iz kataloga; sekcija je u `SOURCE_ADDITIONS`.
- `alarmNotice.*` (u `hr.ts` i `en.ts`): poruka e-pošte operaterima kad se alarm spremnosti otvori ili zatvori (`server/alarms/alarm-notifier.ts`, NF-O-ALARMI-DOJAVA-SRV): naslov i tekst s `{label}` (vrsta alarma, `kind.*`) i `{time}`. Test `server/alarms/alarm-notifier.test.ts` čita ih iz kataloga; sekcija je u `SOURCE_ADDITIONS`.
- `tsa.*`: razlozi neuspjeha porta žiga vremena (`server/external/tsa/errors.ts`, ISTR-2). Radnik ih zapisuje uz prazninu dana; studentu se ne prikazuju. Test `server/external/tsa/errors.test.ts` provjerava da svaki kod ima tekst i da sekcija nema drugih ključeva.
- `labels.*`: greške zapisa labela repoa (`scripts/engineering/bot-labels.ts`, DAN-724-2a2). Test `scripts/engineering/bot-labels.test.ts` provjerava da svaki kod ima tekst i da sekcija nema drugih ključeva.

## Katalog sučelja (S-1L.1, DAN-768)

- `hr.ts` i `en.ts` su izvor istine za tekstove sučelja. Preneseni su iz Ductusa `src/lib/i18n/messages.hr.ts` i `messages.en.ts` na `d52a92c3`. Mijenjana su samo četiri teksta, u oba jezika (zapisano odstupanje od prijenosa, `SOURCE_TEXT_CHANGES` u `source.ts`; odluka Ductus#1836 c.6889314023): radnje kopiranja ranijeg i neposlanog teksta sad govore o međuspremniku, jer `PRODUCT.md` §5 korijen „kopir-” dopušta samo u „Kopiraj navod”, „kopiranje navoda” i „Kopirano u međuspremnik”. U engleskom je i imenica „copy” (hrvatski „kopija”, koji nije korijen „kopir-”, ostaje) u jedanaest tekstova odjave `auth.*` postala „version” (nalaz reviewa ductura/server#38 c.6889516654). Digest izvora ostaje digest Ductusa; test ga uspoređuje nakon što vrati izvorne tekstove tih četiriju putanja. Šest hrvatskih ključeva preimenovano je u engleske (`SOURCE_KEY_RENAMES` u `source.ts`): `workspace.upute` → `workspace.instructions`, `workspace.rad` → `workspace.work`, `prijava` → `signIn`, `statusPage.states.radi|ne_radi|nije_ukljuceno` → `working|notWorking|notEnabled`.
- `Messages` je oblik tablice `hr`; `en` ga mora ispuniti (`satisfies Messages`), pa ključ koji nedostaje ruši typecheck. `MessageKey` su putanje do tekstova u `hr`, a `textOf(tablica, ključ)` čita tekst; ključ koji `hr` nema ne prolazi typecheck.
- Ključevi koji su vrijednosti s poslužitelja (vrste rada, stanja, pravila AI-ja) zadržavaju `snake_case`; zatvoreni popis je `LOCALE_KEYS` u `eslint.config.ts`.
- Testovi: `source.test.ts` (SHA-256 svih parova izvorna putanja i tekst jednak je onome iz izvora; konstante u `source.ts`; `@ts-expect-error` slučajevi za ključ koji nedostaje). Konstante digesta iz Ductus checkouta ponovno računa `pnpm tsx scripts/locales/source-digest.ts <ductus>`.

### Dug

- Zadatak je rezan na tri PR-a (Ductus#1836 c.6888942518). Slijede PR-a2 (`parity.ts` i `parity.test.ts`: isti ključevi, duljine popisa i `{placeholderi}` u `hr` i `en`) i PR-a3 (`messages.test.ts` i `messages-en.test.ts`: rječnik zabranjenih izraza, prijava samo AAI@EduHr, ime „Ductura”).
- Iz Ductus `messages.test.ts` nije prenesen slučaj „ne ponavlja tekst stanja spremanja iz `@/domain/sync/labels`”: tog modula ovdje nema. Vraća se sa zadatkom koji prenosi sync oznake.
- `messages-en.test.ts` (PR-a3) i dalje provjerava englesku kolonu rječnika kao popis korijena; uz njega sad radi skener (niže), koji čita oba jezika s `findForbiddenTerms` kao u Ductusu. Test ostaje kao dodatna provjera.

## Skener zabranjenih izraza (S-1L.1 PR-b2, DAN-768)

`scanLocales(root)` u `scripts/forbidden-terms/scan.ts` čita svaki tekst u `locales/`; pokreće ga `scripts/forbidden-terms/scan.test.ts` u `pnpm test` (ugovor Ductus#1836 c.6890523605, potvrda c.6890541239).

- Svaka datoteka u `locales/` mora biti na zatvorenom popisu: katalog (`CATALOGUES`: `hr.ts`, `en.ts`, `hr.json`) ili ne-katalog s razlogom (`NOT_CATALOGUES`, i `*.test.ts`). Nova datoteka ili podmapa ruši skener, pa novu datoteku treba razvrstati u `scan.ts`. `source.ts` je namjerno ne-katalog: čuva izvorne Ductus tekstove kao zapis.
- `.ts` katalog čita se kao podatak iz sintaksnog stabla, bez izvođenja ijednog retka (DAN-774). Katalog smije imati samo `import type`, tipove i `const` deklaracije čije su vrijednosti stringovi, predlošci stringova, literali objekata i popisa i ranije konstante iste datoteke; `as`, `satisfies` i zagrade se preskaču. Sve ostalo je greška ulaza: getter, setter, metoda, Proxy, poziv, `__proto__`, izračunati ključ, spread, polje s rupom, naredba, funkcija i uvoz vrijednosti. Zato getter ne može vratiti tekst drukčiji od onoga koji skener čita. Skener čita svaki izvoz (i popise); list koji nije string i dvaput napisan ključ ruše skener.
- `textOf` je zato u `text-of.ts`, izvan kataloga. Skener ne čita ne-kataloge (`NOT_CATALOGUES`) i ne sprječava da kod izvan kataloga promijeni tablicu nakon učitavanja; to i dalje provjerava review. Test provjerava točan broj pročitanih tekstova (1409, 1409 i 34); kad se tekst doda ili makne, broj se mijenja u testu.
- Svaki tekst prolazi rječnik obaju jezika (`findForbiddenTerms`) i provjeru znakova (`unreadableCharacters`). U `en` nije dopušteno hrvatsko slovo, ni tekst jednak hrvatskom na istoj putanji, osim putanja na popisu `SAME_IN_BOTH` (imena i riječi iste u oba jezika).
- Iznimke su zatvoren popis `EXCEPTIONS`; danas samo doslovni „Risk:” u `hr.json` `gate.risk_invalid` i `gate.risk_below_floor` (ime retka u opisu PR-a). Zastarjela stavka `EXCEPTIONS` ili `SAME_IN_BOTH` ruši skener.

Tekstovi sučelja moraju poštovati rječnik zabranjenih izraza (Ductus `docs/PRODUCT.md` §5).

## Dodavanje jezika (S-1L.5, DAN-781)

Hrvatski je zadani jezik sučelja i uvijek se nudi, prvi. Drugi se jezik nudi samo kad je njegov katalog potpun prema `hr`: `OFFERED_LANGUAGES` u `parity.ts` računa se iz `offeredLanguages(messagesHr, INTERFACE_CATALOGUES)` pri učitavanju. Nepotpun katalog ispada iz ponude sam, bez ručnog isključivanja.

Katalog je potpun (`isCompleteCatalogue`) kad vrijedi sve od ovoga:

- ima svaki ključ iz `hr` i nijedan drugi, na istoj dubini (ugniježđen ključ koji `hr` nema je višak);
- svaki popis ima jednako stavki kao u `hr`, a gdje `hr` ima popis, i kandidat ima popis (ne tablicu s ključevima `0`, `1`…);
- svaki tekst ima iste `{placeholdere}` kao hrvatski;
- svaki tekst ima barem jedno vidljivo slovo, broj, interpunkciju ili simbol; razmaci, znakovi nulte širine, meka crtica, samostalni kombinirajući znakovi (npr. U+034F), znakovi privatne uporabe i prazna slova-ispune ne broje se;
- katalog se može pročitati do kraja (katalog koji baci grešku nije potpun).

Kandidat je samo kod od dva mala slova (ISO 639-1) različit od `hr`; unos `hr`, `HR`, ` hr` ili `hr-HR` se zanemaruje. Zadani jezik ne dolazi iz popisa kandidata, pa ga ni pogrešan unos ne može zamijeniti ni maknuti; popis koji se ne može pročitati ostavlja samo hrvatski. `INTERFACE_CATALOGUES` i `OFFERED_LANGUAGES` su zamrznuti.

### Postupak

1. Dodaj `locales/<kod>.ts` (kod jezika po ISO 639-1, npr. `de`) s izvozom `messages<Kod>` i `satisfies Messages`, po uzoru na `en.ts`. Typecheck ruši katalog kojem nedostaje ključ.
2. Upiši izvoz u `INTERFACE_CATALOGUES` u `parity.ts` i u `locales/index.ts`.
3. Razvrstaj novu datoteku u `CATALOGUES` skenera (`scripts/forbidden-terms/scan.ts`) s jezikom i imenom izvoza; nerazvrstana datoteka ruši skener. Rječnik zabranjenih izraza za taj jezik mora postojati prije nego što se jezik ponudi.
4. Ažuriraj očekivane vrijednosti u testovima: `Object.keys(INTERFACE_CATALOGUES)` i `OFFERED_LANGUAGES` u `available.test.ts` te broj pročitanih tekstova u `scripts/forbidden-terms/scan.test.ts`.

### Provjere prije PR-a

- `pnpm typecheck`: katalog ispunjava `Messages`.
- `pnpm test`: `available.test.ts` (jezik je u `OFFERED_LANGUAGES`), `parity.test.ts` i skener zabranjenih izraza.
- Ručno: `catalogueGaps(messagesHr, messages<Kod>)` vraća prazne `missing`, `extra` i `placeholders`; ako jezik nije u ponudi, to su razlozi.
- Jezik koji nije preveden do kraja ostaje izvan `INTERFACE_CATALOGUES` ili izvan ponude; djelomičan prijevod se ne nudi.
