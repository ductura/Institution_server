# Izvor zalijepljenog teksta v1

Zadatak: PASTE-IZVOR-SRV `paste-izvor-srv` (Ductus#2074, nalog c.7877834868; Daniel 18. 12. 2026. „Može da”, analiza `_raspored/analize/slicne-aplikacije-sto-dodati-1812.md`). Rizik: kritično (evidencija). Status: **aditivno, unatrag kompatibilno** (API 1.403.0, nova ruta `evidence.commit-paste.post`). Dopunjuje Ductus `docs/contracts/evidence-segment-v4.md` (format `ductus-evidence-segment-v4`); u svemu što ovdje nije rečeno vrijedi taj ugovor.

## Zašto

Danas evidencija za svako lijepljenje zna samo da je bilo lijepljenje (`source: "paste"`). Sažetak procesa zato sva lijepljenja broji kao lijepljenja bez promatranog izvora (`pastesWithoutSource`, D-137). Nastavnik ne vidi razliku između teksta koji je student premjestio unutar svog rada, teksta iz svog drugog dokumenta u Ducturi i teksta izvana. Uzor je Cadmus, koji lijepljenje iz istog zadatka razlikuje od vanjskog.

## Načela

- Izvor kaže **odakle je tekst došao, nikad tko ga je napisao**. Nema modela, detektora, postotka AI-ja ni ocjene. Uz prikaz uvijek stoji napomena „nije dokaz autorstva” (C-6, P-1). Student i nastavnik vide iste podatke.
- Izvor nikad ne blokira predaju, ne odbija odsječak i ne zaustavlja sinkronizaciju. Tvrdnja koja se ne potvrdi prikazuje se kao lijepljenje bez promatranog izvora, kao danas (lažno negativan ishod, nikad lažno pozitivan).
- **Ništa o vanjskom izvoru:** nema URL-a, naslova, autora, HTML-a ni teksta tuđe stranice ili datoteke. Za vanjski izvor bilježi se samo razred međuspremnika iz zatvorenog popisa (`word`, `web`, `other`).
- **Ništa o izvoru u Ducturi osim id-a:** za dokument u Ducturi bilježe se samo njegov id i hash zalijepljenog teksta (D9), kao za ostala podrijetla iz v4.
- Klijent i dalje ne piše ni u jednu tablicu evidencije. Izvor putuje u bajtovima potpisanog odsječka, a poslužitelj ga prima kroz postojeći RPC commita.

## Polja događaja

Oba polja postoje samo u `ductus-evidence-segment-v4`, samo na događaju `paste` i nikad oba na istom događaju. Odsječak v2 ili v3 s bilo kojim od njih odbija se kao nepoznat ključ. Odsječak s bilo kojim od njih je v4 (`evidenceSchemaForEvents`).

| Izvor lijepljenja                       | Polje događaja                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------- |
| isti rad                                | `pasteOrigin: { kind: "ductura-document", refId: <documentId odsječka>, textSha256 }` |
| drugi dokument istog studenta           | `pasteOrigin: { kind: "ductura-document", refId: <id tog dokumenta>, textSha256 }`    |
| izvan Ducture: Word i slični uređivači  | `pasteExternal: "word"`                                                               |
| izvan Ducture: web                      | `pasteExternal: "web"`                                                                |
| izvan Ducture: ostalo                   | `pasteExternal: "other"`                                                              |
| nije promatrano (stari klijent, `drop`) | bez polja, kao danas                                                                  |

`pasteOrigin` zadržava točno tri ključa iz v4. Zatvoren skup `kind` postaje `ai-response`, `source-notebook`, `ductura-document`. `refId` je kanonski UUID v4 u malim slovima: id dokumenta u Ducturi (`evidence.document.id`, `gen_random_uuid()`). `textSha256` je hash teksta događaja prema definiciji „Tekst događaja” iz v4 ugovora. Isti rad nije posebna vrsta: to je `ductura-document` čiji je `refId` jednak `documentId` odsječka.

`pasteExternal` je jedan niz iz zatvorenog skupa `word`, `web`, `other`. Bilo koja druga vrijednost (velika slova, `null`, objekt, URL) odbija se.

## Kako editor razvrstava lijepljenje (klijent)

Pravila su ovdje da bi klijent i poslužitelj imali isti rječnik. Bilježenje na klijentu je zaseban WEB zadatak.

1. **Ductura.** Pri kopiranju iz editora Ducture editor u međuspremnik uz tekst stavlja vlastiti zapis s id-em dokumenta i ničim drugim. Ako lijepljenje nosi taj zapis i tekst je isti, događaj dobiva `pasteOrigin` vrste `ductura-document`. Taj id je tvrdnja koju poslužitelj tek treba potvrditi (niže, „Presuda”).
2. **Word.** Inače, ako `text/html` nosi trag uređivača teksta (`urn:schemas-microsoft-com:office:word`, `ProgId` `Word.Document`, stilovi `mso-` ili `meta name="generator"` uređivača poput LibreOfficea), vrijednost je `word`.
3. **Web.** Inače, ako postoji `text/html`, vrijednost je `web`.
4. **Ostalo.** Inače, kad postoji samo običan tekst, vrijednost je `other`.

Editor HTML i ostale vrste iz međuspremnika čita samo lokalno, za ovu odluku, i odmah ih odbacuje. URL izvora (npr. `SourceURL` u Windows formatu HTML-a), naslov i sadržaj nikad ne ulaze u događaj, u dnevnik ni u zahtjev.

## Prihvat

`POST /api/v1/evidence/commit/paste` (`evidence.commit-paste.post`), pristup `student_owner`. Tijelo, zaštite, protokoli, odgovori i potvrda jednaki su kao kod `evidence.commit-four.post`. Razlika je samo u tome što v4 odsječak smije nositi i izvor lijepljenja.

| Odsječak v4 nosi                                        | `evidence.commit.post` | `evidence.commit-four.post` | `evidence.commit-paste.post` |
| ------------------------------------------------------- | ---------------------- | --------------------------- | ---------------------------- |
| samo događaje v3 i `ai-transfer`                        | 422                    | prihvaća                    | prihvaća                     |
| `pasteOrigin` vrste `ductura-document`                  | 422                    | 422                         | prihvaća                     |
| `pasteExternal`                                         | 422                    | 422                         | prihvaća                     |
| `pasteOrigin` vrste `ai-response` ili `source-notebook` | 422                    | 422                         | 422                          |
| `import`                                                | 422                    | 422                         | 422                          |

Zašto nova ruta: `summary` rute `evidence.commit-four.post` kaže da se `pasteOrigin` odbija, a `contracts:breaking` svaku promjenu `summary` smatra prijelomnom. Postojeće rute zato ostaju bajt po bajt kakve jesu.

Pri prihvatu se provjerava samo oblik (zajednički `isEvidenceSegment`). Poslužitelj ne čita izvorni dokument i ne odbija odsječak zbog izvora. Tuđi ili nepostojeći `refId` prihvaća se kao i svaki drugi, jer je tvrdnja već zapisana u bajtovima odsječka. Presuda kasnije za njega daje „nije promatrano” (C7). Nema nove tablice ni migracije.

## Presuda (sljedeći korak: projekcija)

Presuda se ne donosi pri prihvatu, nego u projekciji nakon uspješnog replaya. Razlog: za razliku od AI odgovora i stavke bilježnice (E5 u v4 ugovoru), revizije dokumenta u Ducturi su nepromjenjive (`evidence.document_checkpoint`), pa se ista presuda može izračunati uvijek iznova iz same evidencije. Zato ne treba zapisivati presudu ni uzimati bravu na tuđem retku u transakciji commita.

`ductura-document` je **potvrđen** samo kad vrijedi sve od sljedećeg:

1. hash teksta događaja izračunan iz koraka jednak je `textSha256`;
2. tekst događaja nije prazan i nema elemenata bez teksta (citat, fusnota, formula, prijelom retka): takav događaj nema jednoznačan tekst i daje „nije promatrano”;
3. dokument `refId` pripada istom studentu i istoj ustanovi (tuđi i nepostojeći daju isti ishod);
4. tekst događaja je neprekinut, točan podniz teksta tog dokumenta (bajtno, bez normalizacije, K14):
   - za isti rad: u stanju dokumenta neposredno prije događaja, koje daje replay;
   - za drugi dokument: u nekoj njegovoj reviziji prihvaćenoj prije ovog odsječka.

Tekst dokumenta u točki 4 obuhvaća i tekst ćelija tablice, svaku ćeliju zasebno: slova kopirana iz ćelije neprekinut su podniz te ćelije, a ne susjednih. Lijepljenje **u** ćeliju editor bilježi kao `paste` bez `pasteOrigin` kad je tekst iz Ducture, jer korak zamjenjuje cijelu tablicu pa događaj nema jednoznačan tekst (točka 2). Ishod je tada „nije promatrano”, nikad izvor izvana. Vrijedi od spajanja web dijela zadatka ED-CELIJA-PODRIJETLO (Ductus#2088).

Inače je ishod „nije promatrano”, kao danas. Brisanje dokumenta zbog roka čuvanja vraća ishod na „nije promatrano”, nikad na pogrešan izvor.

`pasteExternal` nema presudu. To je opažanje editora o razredu međuspremnika, a poslužitelj ga ne može ni potvrditi ni opovrgnuti. Prikazuje se kao opažanje editora, nikad kao utvrđena činjenica.

## Prikaz (zaseban WEB korak)

Projekcija i sažetak procesa nose samo vrstu izvora (`same-work`, `own-document`, `external` s razredom ili „nije promatrano”). Nikad ne nose tekst izvora, položaj podniza, naslov ni id tuđeg dokumenta. Tekstovi sučelja idu kroz `locales/` i skener zabranjenih izraza. Udjeli i zbrojevi zalijepljenog teksta ne računaju se (G1).

## Testovi u ovom koraku

- `server/domain/forensics/evidence-segment-v4.test.ts`: prihvaća `ductura-document` i sve tri vrijednosti `pasteExternal`. Odbija: v2 i v3 s njima, nepoznatu vrijednost, veliko slovo, `null`, objekt, URL, `pasteExternal` uz `drop`, `editor` i `import`, oba polja na istom događaju, `refId` koji nije UUID v4 i dodatni ključ. Izbor sheme daje v4.
- `server/evidence/service.test.ts`: `evidence.commit-four.post` i `evidence.commit.post` odbijaju svaki izvor lijepljenja bez pohrane i commita. `evidence.commit-paste.post` ga commita pod deskriptorom v4, a i dalje odbija `import`, `ai-response` i `source-notebook`.
- `server/http/evidence-commit-paste.pg.integration.test.ts` (pravi PostgreSQL, rute kako ih montira `server.ts`): odsječak s `pasteExternal`, s `pasteOrigin` istog rada i s tuđim dokumentom na `/commit/paste` dobiva potpisanu potvrdu koja imenuje v4, a isti odsječci na `/commit` i `/commit/v4` daju 422 i ništa ne pohranjuju; `ai-response` je 422 i na `/commit/paste`.
- Vektori `evidence.commit-paste.post` jednaki su vektorima `evidence.commit-four.post` i prolaze lažni poslužitelj.

## Otvoreno

- **Ductus `docs/contracts/evidence-segment-v4.md`**: tablicu `pasteOrigin.kind` i novo polje `pasteExternal` upisuje orkestrator (docs Ductusa ne mijenja pisac). Do tada je mjerodavan ovaj dokument.
- **Projekcija presude i prikaz**: zaseban kritični SRV korak (presuda iz replaya i nepromjenjivih revizija) i WEB korak (bilježenje u editoru i prikaz). Dok ne postoje, izvor je zapisan u evidenciji, ali se nigdje ne prikazuje.
- **`drop`** i dalje ne nosi izvor (O-6 iz #1659).
- **Rad tima**: dokument tima čiji je nositelj drugi član ne pripada studentu koji lijepi. Presuda za njega daje „nije promatrano” dok vlasnik ne odluči drukčije.
