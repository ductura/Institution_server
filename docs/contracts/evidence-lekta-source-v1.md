# Izvor „alat: Lekta” u zapisu rada (odsječak v5, vrsta podrijetla `lekta`)

Zadatak: EVID-LEKTA-IZVOR-SRV (`Risk: critical`). Nalog orkestratora na Ductus#2074 (c.7826348285). Podloga je Danielova odluka od 18. 12. 2026. („Može da”). Nakon spajanja slijedi EVID-LEKTA-IZVOR-WEB.

**Status: PRIJEDLOG, ugovor bez koda.** Kao [odsječak v4](https://github.com/danielrisavi77-create/Ductus/blob/main/docs/contracts/evidence-segment-v4.md) (D-269 O8), ovaj dokument definira jednu novu verziju formata i popis testova koje implementacija mora imati prije prvog retka koda. Prijedlog vrijedi tek kad ga potvrdi nositelj M3 (vlasnik). Dok se to ne dogodi, nijedan implementacijski korak ne počinje (CLAUDE.md: „ništa se ne gradi na odluci sa statusom PRIJEDLOG ako bi promjena bila skupa”). Pitanja za vlasnika su na kraju (L-1 do L-6).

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

`lektaSuggestion` je objekt s točno pet ključeva:

| Ključ            | Oblik                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `suggestionId`   | Kanonski UUID v4, mala slova; nil UUID se odbija. Stvara ga klijent pri prikazu prijedloga (L-1).                                     |
| `profileId`      | Id Lekta profila fakulteta, isti oblik kao `lekta.profile` u postavkama (`^[a-z0-9][a-z0-9-]{0,63}$`).                                |
| `profileVersion` | Verzija paketa pravila iz koje je prijedlog, cijeli broj od 1 do 2^31 − 1 (D-117: pravila se prikazuju s verzijom paketa).            |
| `ruleId`         | Id pravila u paketu, `^[a-z0-9][a-z0-9._-]{0,127}$`. Ne nosi tekst pravila.                                                           |
| `textSha256`     | `^[0-9a-f]{64}$`: SHA-256 teksta koji događaj umeće, po definiciji „tekst događaja” iz v4. Za čisto brisanje to je hash praznog niza. |

`suggestionSha256` = SHA-256(JCS(`lektaSuggestion`)) računa poslužitelj. Koristi se kao ključ jedinstvenosti, nikad kao polje događaja.

**Granice događaja (protiv „pranja” teksta, L-2).** Lektin prijedlog je mala promjena. Događaj `lekta` umeće najviše `LEKTA_EVENT_TEXT_MAX` znakova (prijedlog: 2000 UTF-16 jedinica, isto kao `LEKTA_EDIT_BEFORE_MAX`) i dira najviše jedan blok. Veći ili višeblokovni događaj odbija se kao neispravan. Zato se zalijepljen ili napisan odlomak ne može prikazati kao Lektin.

## Prihvat

Pravilo iz Ductus `docs/backend/evidencija.md` §4.1 ostaje: prihvat ne pokreće replay.

| Provjera                                                                                                                            | Gdje                                                                  | Ishod neuspjeha                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Oblik i granice `lektaSuggestion`                                                                                                   | Zajednički `isEvidenceSegment` na klijentu i poslužitelju             | `invalid`                                                                                          |
| `textSha256` je jednak hashu teksta izračunanog iz koraka samog događaja                                                            | Web proces, iz koraka odsječka, bez stanja dokumenta (kao presuda v4) | `invalid`                                                                                          |
| `profileId` je profil koji rad slijedi (`app.work_export_format`: unit, other; za `free` nijedan) ili je to bio u trenutku prihvata | RPC commit i `reserve`, u istoj transakciji                           | Presuda `profile_mismatch`. Prihvat ne pada, a prikaz pokazuje „alat: Lekta (drugi profil)” (L-3). |
| Jedan `suggestionId` veže najviše jedan događaj u lancu dokumenta                                                                   | Isti RPC, jedinstveno ograničenje `(document_id, suggestion_id)`      | `invalid`. Ponovno slanje istog odsječka nakon prekida je idempotentno.                            |

Poslužitelj ne pokreće Lektu i ne tvrdi da je prijedlog Lektin. Tvrdnja je klijentova, kao `pasteOrigin` u v4. Poslužitelj provjerava samo ono što može: oblik, granice, hash teksta, profil rada i jedinstvenost. To je granica ugovora, a prikaz je mora reći (L-4).

## Podrijetlo (sastav i rasponi)

Zatvoreni popisi `work.origin-composition.get` (šest vrsta) i `work.origin-composition-second.get` (sedam vrsta) ne smiju dobiti novu vrijednost: to lomi klijente (`contracts:breaking`). Zato:

- **Nova vrsta `lekta` samo u novim rutama.** `work.origin-composition-third.get` (`/origin-composition/v3`) daje osam vrsta ovim redom: `typed`, `assistant_inserted`, `assistant_match`, `imported_file`, `pasted_known`, `pasted_unknown`, `unknown_input`, `lekta`. Isto vrijedi za raspone (`work.origin-segments-second.get`, `kind` uključuje `lekta`).
- **Stare rute ostaju bajt-iste po obliku.** U v1 i v2 sastava promjena vrste `lekta` broji se kao `typed`, jer je danas tako. Ne prelazi u `pasted_unknown`, jer nije neobjašnjeni unos. To je jedina vrsta koja se u starim rutama spaja s `typed` (L-5).
- **Upis.** `work.origin-changes.post` prima `kind: "lekta"` samo uz `suggestionId` koji je već prihvaćen u lancu istog dokumenta. Inače 422. Klijent tako ne može upisati Lektin udio bez događaja u potpisanom lancu.
- **Postojeći `lektaEdits`** (PODRIJETLO-LEKTA-SRV) ostaje kakav je: ulaz za Labov `withoutLekta`. Raspon `lekta` i `lektaEdit` opisuju isto mjesto. Raspon iz upisa koji nema odgovarajući `lektaEdit` iste revizije odbija se s 422 (L-6).
- Isti odgovor za studenta vlasnika i čitatelje rada kroz `app.origin_work_access` (C-23). Tuđe, nepoznato i neispravno je isti 404. Nema teksta, vremena, brzine ni izvedene mjere.

## Baza (implementacijski PR, ne ovaj)

- `evidence.lekta_suggestion_link`: `(document_id, institution_id, segment_hash, event_sequence, suggestion_id, suggestion_sha256, profile_id, profile_version, rule_id, verdict)`. Samo dodavanje (okidač kao `lekta_edit_guard`), forsirani RLS, bez pristupa za `ductus_app`, pisanje samo kroz RPC commita; redci u pgTAP matrici (030, 002).
- Vrsta `lekta` u `evidence.origin_change` i `evidence.origin_segment` (CHECK); nove funkcije `app.work_origin_composition_v3` i čitač raspona v2, s pravom iz `app.origin_work_access`.
- Nijedna postojeća funkcija ne mijenja odgovor.

## Testovi koje implementacija mora imati (prije koda)

| Oznaka | Test                                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| T1     | Zlatni vektori v5: valjan odsječak s `lekta`, kanonski JCS i hash; v2 do v4 vektori nepromijenjeni bajt po bajt.                      |
| T2     | `lekta` ili `lektaSuggestion` u v2, v3 ili v4 odbija se; `lektaSuggestion` uz drugi izvor odbija se; `lekta` bez njega odbija se.     |
| T3     | Svaki ključ `lektaSuggestion`: nedostaje, višak, krivi oblik, nil UUID, velika slova, NFC i NFD tekst daju različit `textSha256`.     |
| T4     | Granice: 2000 znakova prolazi, 2001 se odbija; događaj preko dva bloka odbija se.                                                     |
| T5     | `textSha256` različit od teksta iz koraka odbija se pri prihvatu.                                                                     |
| T6     | Isti `suggestionId` u drugom događaju istog dokumenta je `invalid`; isti odsječak poslan dvaput je idempotentan.                      |
| T7     | Profil koji rad ne slijedi daje presudu `profile_mismatch`, a prihvat ne pada.                                                        |
| T8     | Sastav v1 i v2: `lekta` se broji kao `typed`, oblik bajt-isti; v3 ima osam vrsta i isti odgovor za vlasnika i čitatelje; tuđe je 404. |
| T9     | `origin-changes` s `lekta` bez prihvaćenog `suggestionId` je 422 i ništa se ne upisuje.                                               |
| T10    | Rezervacije `applied-suggestion` i `own-variant` i dalje se odbijaju u v5.                                                            |
| T11    | Odbijen prijedlog: nijedan zapis, nijedan redak, nijedna promjena udjela (test na razini toka WEB-a, EVID-LEKTA-IZVOR-WEB).           |

## Pitanja za vlasnika (nositelj M3)

- **L-1. Tko daje `suggestionId`?** Prijedlog: klijent, pri prikazu prijedloga, jer Lekta radi u pregledniku. Alternativa je zapis prijedloga na poslužitelju prije prihvata, kao `ai-transfer`. To bi tražilo poslužiteljsko pokretanje Lekte i jaču tvrdnju, ali je mnogo veći posao.
- **L-2. Granica od 2000 znakova i jednog bloka.** Je li to dovoljno za sve Lektine prijedloge (npr. preoblikovanje navoda u bibliografiji)? Broj mjeri Lab (LAB-EDITORA-PROTO, točka 5, „Lekta u zapisu”) i ne izmišlja se. Do mjerenja vrijedi 2000.
- **L-3. Krivi profil.** Prijedlog je presuda bez odbijanja, jer promjena profila fakulteta tijekom pisanja ne smije zaustaviti sinkronizaciju. Alternativa je `invalid`.
- **L-4. Tekst prikaza.** Prijedlog: „alat: Lekta”, uz napomenu da je to zapis o načinu unosa, ne ocjena i ne presuda (analiza Undertexta §3.3).
- **L-5. Stare rute sastava.** Prijedlog: `lekta` se u v1 i v2 broji kao `typed`, jer je i danas tako. Alternativa je `unknown_input` u v2, ali to bi starim klijentima povećalo „neobjašnjeni unos”.
- **L-6. Veza s `lektaEdits`.** Prijedlog: raspon `lekta` traži odgovarajući `lektaEdit` iste revizije. Tako dva zapisa o istoj promjeni ne mogu reći različito.
