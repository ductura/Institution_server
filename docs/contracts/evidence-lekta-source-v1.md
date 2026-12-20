# Izvor „Lekta (pravila fakulteta)” u zapisu rada (odsječak v5, vrsta podrijetla `lekta`)

Zadatak: EVID-LEKTA-IZVOR-SRV (`Risk: critical`). Nalog orkestratora na Ductus#2074 (c.7826348285). Podloga je Danielova odluka od 18. 12. 2026. („Može da”). Nakon spajanja slijedi EVID-LEKTA-IZVOR-WEB.

**Status: POTVRĐENO 20. 12. 2026. (Daniel, nositelj M3: „Može” na preporuke L-1 do L-6 u sesiji Poslužitelja; zapis na SRV#1820). Izmjena nakon pregleda (c.7879751661): rečenica uz L-4 promijenjena je jer je prijašnja sadržavala izraz iz rječnika PRODUCT §5; nova rečenica čeka ponovnu potvrdu vlasnika. Nakon pregleda c.7880063978 `suggestionId` nastaje pri svakom prihvatu, a ne pri prikazu (L-1); i to čeka potvrdu vlasnika.** Ugovor bez koda, kao [odsječak v4](https://github.com/danielrisavi77-create/Ductus/blob/main/docs/contracts/evidence-segment-v4.md) (D-269 O8): definira jednu novu verziju formata i popis testova koje implementacija mora imati prije prvog retka koda. Implementacija ide u dva PR-a: (1) odsječak v5 i prihvat, (2) podrijetlo v3. Odgovori na pitanja L-1 do L-6 su preporuke na kraju dokumenta.

## Problem

Kad student prihvati Lektin prijedlog (pravopis, interpunkcija, oblik navoda), promjena danas u zapisu nema svoj izvor. Odsječak je bilježi kao `input` ili `unattributed`, a sastav podrijetla kao `typed`. Postoji samo zapis raspona Lektinih promjena uz reviziju (`lektaEdits`, PODRIJETLO-LEKTA-SRV, [origin-segments-v1.md](origin-segments-v1.md)). On služi Labu da Lektine promjene ne broji kao studentove, ali nije dio potpisanog lanca i ne vidi se u sastavu.

Cilj je da prihvaćeni Lektin prijedlog bude zasebna, provjerljiva vrsta izvora:

- nije AI: Lekta je skup pravila fakulteta (D-25, D-117), bez modela i bez vjerojatnosti;
- nije lijepljenje;
- nije studentovo tipkanje.

## Načela

- Izvor kaže **odakle je promjena došla, nikad tko je napisao rad**. Nema vjerojatnosti autorstva, modela, klasifikatora ni ocjene (C-6, P-1, PRODUCT §5).
- **Odbijen prijedlog se ne bilježi.** Ne mijenja tekst, pa nije događaj odsječka i ne ulazi ni u jedan zapis. Isto vrijedi za prijedlog koji je samo prikazan.
- Prijedlog ne nosi tekst rada ni tekst pravila. Nosi samo id-eve, verziju profila i hasheve (D9, C11).
- v2, v3 i v4 ostaju bajt-isti. Stari klijent i stari odsječci rade kao danas.

## Verzija odsječka

Nova verzija je točno jedna: `ductus-evidence-segment-v5`. To je v4 s jednim dodatkom u zatvorenom skupu događaja, izvorom `lekta`. Sva ostala pravila v4, a time i v3 i v2, vrijede nepromijenjena: ključevi odsječka, kanonski JCS, vrijeme samo na cijeloj minuti i bez vremena na događaju (D-24, D-56), rezervacije D-34 i D-132 te granice.

| Pravilo           | Ugovor                                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Odabir sheme      | `evidenceSchemaForEvents` vraća v5 samo ako barem jedan događaj ima izvor `lekta`. Inače vraća v4, v3 ili v2 kao danas, bajt po bajt.                                       |
| Stara zaglavlja   | Odsječak v2, v3 ili v4 s izvorom `lekta` ili ključem `lektaSuggestion` odbija se istim razlogom kao nepoznat izvor ili ključ. Nema tihog spuštanja na `unattributed`.       |
| Paket             | Smije miješati v2 do v5 bilo kojim redom. `predecessorSegmentHash` veže preko granice verzija.                                                                              |
| Rezervacije       | `applied-suggestion` (D-34, prijedlog **nastavnika**) i `own-variant` ostaju rezervirani i odbijeni i u v5. `lekta` nije `applied-suggestion`: izvor je alat, ne nastavnik. |
| Potvrda (receipt) | Imenuje shemu koju je klijent poslao, kao za v4 (ED-D-AITRANSFER-SRV).                                                                                                      |

### Događaj `lekta`

Ključevi događaja v2 (`sequence`, `source`, `steps`, `touchedNodeIds?`, `beforeDocumentHash`, `afterDocumentHash`) ostaju. Uz izvor `lekta` obvezan je točno jedan dodatni ključ, `lektaSuggestion`. Taj ključ uz bilo koji drugi izvor, ili izvor `lekta` bez njega, odbija se.

Jedini izvor oblika za `profileId` i `packageVersion` je shema `format-rules`, jer klijent prijedlog stvara iz paketa koji dobiva tom rutom. Događaj tako nikad ne odbije paket koji `format-rules` smatra valjanim. Je li `profileId` profil rada, ne provjerava oblik nego presuda pri prihvatu (niže). Popis `LEKTA_PROFILE_IDS` u postavkama nije izvor oblika.

`lektaSuggestion` je objekt s točno pet ključeva:

| Ključ            | Oblik                                                                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `suggestionId`   | Kanonski UUID v4, mala slova; nil UUID se odbija. Stvara ga klijent, nov za svaki prihvat (L-1).                                                                        |
| `profileId`      | Id Lekta profila iz paketa pravila: točno oblik `profileId` u `format-rules` (`server/contracts/routes/format-rules.ts`, `^[a-z0-9]+(-[a-z0-9]+)*$`, 1 do 120 znakova). |
| `packageVersion` | Verzija paketa pravila iz koje je prijedlog: točno oblik `packageVersion` u `format-rules` (`^\d+\.\d+\.\d+$`, najviše 40 znakova, npr. `1.2.0`; D-117).                |
| `ruleId`         | Id pravila u paketu, `^[a-z0-9][a-z0-9._-]{0,127}$`. Ne nosi tekst pravila.                                                                                             |
| `textSha256`     | `^[0-9a-f]{64}$`: SHA-256 teksta koji događaj umeće, po definiciji „tekst događaja” iz v4. Za čisto brisanje to je hash praznog niza.                                   |

`suggestionSha256` = SHA-256(JCS(`lektaSuggestion`)) računa poslužitelj. Koristi se kao ključ jedinstvenosti, nikad kao polje događaja.

**Granice događaja (protiv „pranja” teksta, L-2).** Lektin prijedlog je mala zamjena na jednom mjestu. Događaj `lekta` je točno jedna neprekinuta zamjena u jednom bloku (jedan korak zamjene; brisanje i umetanje na istom mjestu) i umeće najviše `LEKTA_EVENT_TEXT_MAX` znakova (2000 UTF-16 jedinica, isto kao `LEKTA_EDIT_BEFORE_MAX`). Više koraka, dva mjesta ili dva bloka odbijaju se kao neispravan događaj. „Prihvati sve” daje onoliko događaja koliko je prijedloga. Zato se zalijepljen ili napisan odlomak ne može prikazati kao Lektin.

**Prijedlog izvan granice.** Neki Lektin ispravak ne stane u jedan korak zamjene, npr. ispravak oblika navoda koji mijenja samo oznaku (kurziv naslova) ili traži više koraka. Klijent takav prihvat bilježi kao i danas, kao običan događaj bez izvora `lekta` i bez `lektaSuggestion`. Prije slanja svaki događaj `lekta` provjerava istim zajedničkim `isEvidenceSegment`; događaj koji ne prolazi granicu nikad se ne šalje kao `lekta`. Zato prihvat Lektina prijedloga nikad ne zaustavlja lanac ni sinkronizaciju.

**Poništavanje i ponovni prihvat.** `suggestionId` nastaje pri svakom prihvatu, ne pri prikazu. Poništavanje prihvaćenog prijedloga (Ctrl+Z) običan je događaj uređivanja, kao i svako drugo poništavanje danas: nema izvor `lekta` ni `lektaSuggestion`. Ponovni prihvat istog prikazanog prijedloga novi je događaj `lekta` s novim `suggestionId`. Ponovljeni `suggestionId` u drugom događaju zato znači kvar klijenta i ostaje `invalid`; isti odsječak poslan ponovno ostaje idempotentan.

## Prihvat

Pravilo iz Ductus `docs/backend/evidencija.md` §4.1 ostaje: prihvat ne pokreće replay.

| Provjera                                                                                                                              | Gdje                                                                  | Ishod neuspjeha                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Oblik i granice `lektaSuggestion`                                                                                                     | Zajednički `isEvidenceSegment` na klijentu i poslužitelju             | `invalid`                                                                                    |
| `textSha256` je jednak hashu teksta izračunanog iz koraka samog događaja                                                              | Web proces, iz koraka odsječka, bez stanja dokumenta (kao presuda v4) | `invalid`                                                                                    |
| `profileId` je profil koji rad slijedi u trenutku prihvata na poslužitelju (`app.work_export_format`: unit, other; za `free` nijedan) | RPC commit i `reserve`, u istoj transakciji                           | Presuda `profile_mismatch`. Prihvat ne pada, a prikaz pokazuje „Lekta (drugi profil)” (L-3). |
| Jedan `suggestionId` veže najviše jedan događaj u lancu dokumenta                                                                     | Isti RPC, jedinstveno ograničenje `(document_id, suggestion_id)`      | `invalid`. Ponovno slanje istog odsječka nakon prekida je idempotentno.                      |

Poslužitelj ne pokreće Lektu i ne tvrdi da je prijedlog Lektin. Tvrdnja je klijentova, kao `pasteOrigin` u v4. Poslužitelj provjerava samo ono što može: oblik, granice, hash teksta, profil rada i jedinstvenost. To je granica ugovora, a prikaz je mora reći (L-4).

## Podrijetlo (sastav i rasponi)

Zatvoreni popisi `work.origin-composition.get` (šest vrsta) i `work.origin-composition-second.get` (sedam vrsta) ne smiju dobiti novu vrijednost: to lomi klijente (`contracts:breaking`). Zato:

- **Nova vrsta `lekta` samo u novim rutama.** `work.origin-composition-third.get` (`/origin-composition/v3`) daje osam vrsta ovim redom: `typed`, `assistant_inserted`, `assistant_match`, `imported_file`, `pasted_known`, `pasted_unknown`, `unknown_input`, `lekta`. Isto vrijedi za raspone (`work.origin-segments-second.get`, `kind` uključuje `lekta`).
- **Stare rute ostaju bajt-iste po obliku.** U v1 i v2 sastava promjena vrste `lekta` broji se kao `typed`, jer je danas tako. Ne prelazi u `pasted_unknown`, jer nije neobjašnjeni unos. To je jedina vrsta koja se u starim rutama spaja s `typed` (L-5).
- **Upis promjene.** `work.origin-changes.post` prima `kind: "lekta"` samo uz `suggestionId` koji je već prihvaćen u lancu istog dokumenta. Inače 422. Klijent tako ne može upisati Lektin udio bez događaja u potpisanom lancu.
- **Redoslijed izvan mreže.** Klijent šalje promjenu `lekta` tek nakon potvrde (receipt) odsječka koji nosi njezin `suggestionId`. Promjena čeka u lokalnom dnevniku zajedno s odsječkom i ne briše se dok je poslužitelj ne primi. Ako ipak dobije 422 jer odsječak još nije primljen, zapis ostaje u dnevniku i šalje se ponovno nakon potvrde tog odsječka. 422 za `suggestionId` koji je u potvrđenom odsječku je konačan i prijavljuje se kao kvar klijenta.
- **Upis raspona.** Postojeći `work.origin-segments.post` ostaje sa zatvorenim popisom od šest vrsta i ne prima `lekta`. Raspon vrste `lekta` upisuje se samo novom rutom `work.origin-segments-second.post` (`/origin-segments/v2`). Ona prima sedam vrsta, a `lekta` samo uz `changeId` promjene vrste `lekta` istog rada. Stari `work.origin-segments.get` vraća takav raspon kao `typed`, kao i sastav v1 i v2.
- **Postojeći `lektaEdits`** (PODRIJETLO-LEKTA-SRV) ostaje kakav je: ulaz za Labov `withoutLekta`. Raspon `lekta` i `lektaEdit` opisuju isto mjesto. Raspon iz upisa koji nema odgovarajući `lektaEdit` iste revizije odbija se s 422 (L-6).
- Isti odgovor za studenta vlasnika i čitatelje rada kroz `app.origin_work_access` (C-23). Tuđe, nepoznato i neispravno je isti 404. Nema teksta, vremena, brzine ni izvedene mjere.

## Baza (implementacijski PR, ne ovaj)

- `evidence.lekta_suggestion_link`: `(document_id, institution_id, segment_hash, event_sequence, suggestion_id, suggestion_sha256, profile_id, package_version, rule_id, verdict)`. Samo dodavanje (okidač kao `lekta_edit_guard`), forsirani RLS, bez pristupa za `ductus_app`, pisanje samo kroz RPC commita; redci u pgTAP matrici (030, 002).
- Vrsta `lekta` u `evidence.origin_change` i `evidence.origin_segment` (CHECK); nove funkcije `app.work_origin_composition_v3` i čitač raspona v2, s pravom iz `app.origin_work_access`.
- Nijedna postojeća funkcija ne mijenja odgovor.

## Testovi koje implementacija mora imati (prije koda)

| Oznaka | Test                                                                                                                                                                                                                                                                                |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1     | Zlatni vektori v5: valjan odsječak s `lekta`, kanonski JCS i hash; v2 do v4 vektori nepromijenjeni bajt po bajt.                                                                                                                                                                    |
| T2     | `lekta` ili `lektaSuggestion` u v2, v3 ili v4 odbija se; `lektaSuggestion` uz drugi izvor odbija se; `lekta` bez njega odbija se.                                                                                                                                                   |
| T3     | Svaki ključ `lektaSuggestion`: nedostaje, višak, krivi oblik, nil UUID, velika slova, NFC i NFD tekst daju različit `textSha256`.                                                                                                                                                   |
| T4     | Granice: 2000 znakova prolazi, 2001 se odbija; dva koraka, dva mjesta ili dva bloka u jednom događaju odbijaju se; „prihvati sve” s tri prijedloga daje tri događaja. Ispravak izvan granice (samo oznaka ili više koraka) klijent šalje bez izvora `lekta` i odsječak se prihvaća. |
| T5     | `textSha256` različit od teksta iz koraka odbija se pri prihvatu.                                                                                                                                                                                                                   |
| T6     | Isti `suggestionId` u drugom događaju istog dokumenta je `invalid`; isti odsječak poslan dvaput je idempotentan. Tok „prihvati → poništi → prihvati opet” daje dva događaja `lekta` s različitim `suggestionId` i poništavanje bez `lektaSuggestion`; lanac se prihvaća.            |
| T7     | Profil koji rad ne slijedi daje presudu `profile_mismatch`, a prihvat ne pada.                                                                                                                                                                                                      |
| T8     | Sastav v1 i v2: `lekta` se broji kao `typed`, oblik bajt-isti; v3 ima osam vrsta i isti odgovor za vlasnika i čitatelje; tuđe je 404.                                                                                                                                               |
| T9     | `origin-changes` s `lekta` bez prihvaćenog `suggestionId` je 422 i ništa se ne upisuje; isti zahtjev nakon prihvata odsječka prolazi (ponovni pokušaj izvan mreže).                                                                                                                 |
| T10    | Rezervacije `applied-suggestion` i `own-variant` i dalje se odbijaju u v5.                                                                                                                                                                                                          |
| T11    | Odbijen prijedlog: nijedan zapis, nijedan redak, nijedna promjena udjela (test na razini toka WEB-a, EVID-LEKTA-IZVOR-WEB).                                                                                                                                                         |
| T12    | `work.origin-segments.post` s `kind: "lekta"` je 422; `work.origin-segments-second.post` prima `lekta` samo uz `changeId` promjene `lekta` istog rada; stari `work.origin-segments.get` vraća taj raspon kao `typed`.                                                               |
| T13    | `profileId` i `packageVersion` koje `format-rules` prihvaća prolaze provjeru oblika događaja, a one koje odbija odbijaju se (isti primjeri u oba testa).                                                                                                                            |

## Pitanja za vlasnika (nositelj M3) i odluke

Vlasnik je 20. 12. 2026. potvrdio svaku preporuku niže („Može”). Ugovor vrijedi kako je napisan, osim nove rečenice uz L-4, koja čeka ponovnu potvrdu.

- **L-1. Tko daje `suggestionId`?** Preporuka: **klijent**, nov pri svakom prihvatu (ne pri prikazu, nakon pregleda c.7880063978). Lekta radi u pregledniku i mora raditi i bez mreže, a zapis prijedloga na poslužitelju prije prihvata (kao `ai-transfer`) zaustavio bi Lektu izvan mreže i tražio bi poslužiteljsko pokretanje Lekte. Tvrdnja ostaje klijentova; jamstvo daju granice (L-2), hash teksta iz koraka, profil rada i jedinstvenost.
- **L-2. Granica.** Preporuka: **jedna neprekinuta zamjena u jednom bloku, najviše 2000 znakova.** Lektini prijedlozi su riječ, interpunkcija ili oblik jednog navoda. Pravilo „jedno mjesto” jače štiti od pranja teksta nego sama duljina. Broj 2000 provjerava Lab (LAB-EDITORA-PROTO, točka 5, „Lekta u zapisu”) i mijenja se samo izmjenom ovog ugovora.
- **L-3. Krivi profil.** Preporuka: **presuda, ne odbijanje.** Fakultet može promijeniti profil dok student piše bez mreže; odbijanje bi zaustavilo sinkronizaciju i izgubilo zapis. Prikaz kaže „Lekta (drugi profil)”.
- **L-4. Tekst prikaza.** Preporuka: **„Lekta (pravila fakulteta)”**, uz rečenicu „Zapis o načinu unosa. Ne ocjenjuje rad i ne procjenjuje autorstvo.” Riječ „alat” sama ne kaže studentu ni nastavniku ništa. Rečenica je promijenjena nakon pregleda (prijašnja je sadržavala izraz iz rječnika PRODUCT §5) i čeka ponovnu potvrdu vlasnika.
- **L-5. Stare rute sastava.** Preporuka: **`typed`**, jer je tako i danas i ništa se staromu klijentu ne mijenja. `unknown_input` bi starom klijentu povećao „neobjašnjeni unos” zbog ispravka pravopisa, što je netočno i nepravedno prema studentu.
- **L-6. Veza s `lektaEdits`.** Preporuka: **raspon `lekta` samo uz `lektaEdit` iste revizije.** Poslužitelj već provjerava `lektaEdit` prema spremljenom tekstu (PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV); tako raspon dobiva istu provjeru, a dva zapisa o istoj promjeni ne mogu reći različito.
