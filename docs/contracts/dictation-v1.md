# Diktiranje v1

Zadatak: DIKTAT-GOVOR-SRV (nalog orkestratora na Ductus#2077, c.7930777982; Daniel 22. 12. 2026.: diktiranje samo kod nas, zvuk ne ide vanjskom servisu). Status: **aditivno, unatrag kompatibilno** (API 1.416.0). Bez migracije, zadano isključeno, bez deploya.

Student izgovori kratak odsječak, poslužitelj vrati hrvatski tekst. Ruta ništa ne upisuje u rad: tekst u rad unosi editor, istim putem kao i svaki drugi unos.

## Načela

- **Samo naša mreža.** Prepoznaje zaseban proces iza priključka `server/dictation` (oblik whisper.cpp poslužitelja, `POST /inference`). Adresa procesa mora biti povratna, privatna ili ime bez točke; uz javnu adresu ili ime poslužitelj se ne pokreće, a preusmjeravanje se odbija.
- **Samo u memoriji.** Zvuk i prepoznati tekst postoje dok traje zahtjev. Ne spremaju se u bazu ni na disk i ne ulaze u log ni u poruku greške. Odgovor nosi `Cache-Control: no-store`.
- **Pristup iz odnosa** (Ustav C-23). Diktira onaj tko bi u rad sada smio upisati izmjenu: student rada, odnosno trenutačni član tima za zajednički dokument. Odluku donosi baza istom funkcijom koju pita i `evidence.commit.post` (`app.evidence_commit_context`), pri svakom pozivu i prije čitanja zvuka. Nastavnik rad čita, ali u njega ne piše, pa dobiva `404`.
- **Duljina je činjenica, ne tvrdnja.** Prima se samo WAV s poznatim oblikom, pa poslužitelj duljinu računa iz bajtova. Procesu zato ne treba ni pretvorba koja bi pisala privremenu datoteku.
- **Neovisno o modelu.** Ugovor i priključak ne imenuju model. Model bira odluka nakon DIKTAT-MODEL-MJERENJE-LAB, a postavlja se u samom procesu.
- **Bez zaključka o osobi.** Glas se ne koristi za prepoznavanje osobe, procjenu ni oznaku.

## Ruta

`POST /api/v1/works/{documentId}/dictation` (`work.dictation.post`, pristup `student_owner`), `application/json`.

- Zahtjev: `{"audioBase64": "…"}`, kanonski standardni Base64.
- Odgovor `200`: `{"text": "…"}`, jedan redak, NFC, do 4000 znakova. Prazan tekst znači da se ništa nije čulo.

Zvuk je WAV: PCM 16 bita, jedan kanal, 16 000 Hz, zaglavlje od točno 44 bajta (`RIFF`, `fmt ` od 16 bajtova, `data`), bez drugih odjeljaka.

| Granica                                | Vrijednost                          |
| -------------------------------------- | ----------------------------------- |
| duljina odsječka                       | 100 ms do 30 s                      |
| veličina datoteke                      | 3244 do 960 044 bajta               |
| odsječaka po osobi u minuti            | 30 (broje se i odbijeni kao `422`)  |
| odsječaka po osobi istodobno           | 2                                   |
| prepoznavanja cijelog procesa odjednom | 8, preko toga `503` s `Retry-After` |
| čekanje na prepoznavanje               | 25 s, zatim `503`                   |

## Kodovi grešaka

| Status | Kod                      | Kada                                                                                              |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------------- |
| 401    | `unauthorized`           | nema žive sesije                                                                                  |
| 503    | `unavailable`            | diktiranje je isključeno, zauzeto, proces ne radi ili ne odgovara po obliku, baza ne odgovara     |
| 415    | `unsupported_media_type` | tijelo nije `application/json`                                                                    |
| 404    | `not_found`              | rada nema, tuđi je, druge je ustanove ili osoba u njega ne piše                                   |
| 409    | `not_accepting`          | rad trenutačno ne prima izmjene (npr. predan je)                                                  |
| 429    | `too_many_attempts`      | granica po osobi; `Retry-After` u sekundama                                                       |
| 413    | `body_too_large`         | tijelo preko granice                                                                              |
| 400    | `invalid_json`           | tijelo nije JSON                                                                                  |
| 422    | `invalid_input`          | ključ viška, Base64 koji nije kanonski, zvuk koji nije opisani WAV, prekratak ili predug odsječak |

Vrijede i zajedničke greške zaštite promjena (`MUTATION_GUARD`) i opće ograničenje prometa. Provjere idu redom iz tablice, pa isključeno diktiranje ne čita ni bajt zvuka.

## Postavke

| Varijabla                   | Značenje                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------- |
| `DUCTURA_DICTATION_ENABLED` | samo `1` uključuje; bez vrijednosti ili `0` ruta je `503`; drugo sprječava pokretanje |
| `DUCTURA_DICTATION_ORIGIN`  | `http://host[:port]` procesa u našoj mreži; obavezno kad je diktiranje uključeno      |

## Uvjeti za proces prepoznavanja

Poslužitelj ih ne može provjeriti, pa ih provjerava onaj tko proces postavlja, prije uključivanja:

- nema izlaza na internet, a dostupan je samo poslužitelju API-ja;
- radi bez pretvorbe zvuka kroz datoteku (`--convert` u whisper.cpp) i bez ispisa prepoznatog teksta u log;
- model je učitan pri pokretanju i ima dopustivu licencu.

## Podrijetlo izdiktiranog teksta

Odluka D-343, plan Ductus#2095; vrijedi od spajanja web dijela tog plana. Ova ruta podrijetlo ne bilježi i odgovor ne nosi nikakvu oznaku diktiranja.

- **Potpisani zapis:** editor frazu upisuje kao `keyless-input`, isto kao svaki drugi unos bez pritiska tipke. Zapis se ne mijenja.
- **Rasponi podrijetla** (`work.origin-segments.post`): web frazu izdiktiranu u Ducturi šalje kao `typed`. Diktiranje samog uređaja editor ne razlikuje od ostalog unosa bez tipke, pa ono ostaje `pasted_unknown` + `unknownInput: true`.
- **Raniji rasponi** ostaju kakvi su zapisani: jedna revizija upisuje se jednom.
- **Bez izdvajanja:** nijedan odgovor ne kaže da je tekst izdiktiran, a za diktiranje nema zbroja, filtra ni izvoza.
- **Provjera trajanja (D-316)** vrijedi i za izdiktirane znakove, jer ulaze u ukupnu duljinu `typed`. Kad granicu ne može objasniti vrijeme, svi rasponi `typed` te revizije spremaju se kao `unknown_input`, i oni koji su doista otipkani. Zato onaj tko postavlja `ORIGIN_TYPED_BOUND` i `ORIGIN_TYPED_RESERVE`, prije uključivanja diktiranja provjerava da podnose govor uz istodobno tipkanje. Vrijednosti se ne pišu u repo.

## Otvoreno

- **Model i veličina poslužitelja:** DIKTAT-MODEL-MJERENJE-LAB. Granice 8 istodobnih i 25 s provjeriti prema izmjerenom kašnjenju.
- **DPIA (D-240):** prije stvarnih studenata; glas je osobni podatak.
- **Diktiranje komentara nastavnika** nije obuhvaćeno: traži pravo pisanja u rad.
- **Više procesa API-ja:** brojači su u memoriji jednog procesa, kao i ostala ograničenja.
