# Od spremanja do predaje i ponovne provjere

**Za provjeru predaje najprije pronađite pokušaj, zatim njegovu potvrdu.** Broj revizije označuje spremljenu inačicu rada. Broj pokušaja razlikuje predaje istoga rada, čak i kad student ponovno preda istu reviziju. Potvrda se odnosi na određenu predaju. Naknadna provjera zapisa ima zaseban ishod.

Tablice opisuju pojedinačnu predaju tekstualnog rada i čitanje reprodukcije (R-194). Nazivi u prvom stupcu opisuju korake postupka. Oznake u kodu pripadaju različitim upitima i ne čine jedan zajednički popis stanja.

## Dopušteni prijelazi

| Prije                              | Događaj i uvjet                                                                                                                            | Poslije                         | Što se iz toga može zaključiti                                                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rad nije započet                   | Student otvori novi rad.                                                                                                                   | Rad u izradi                    | Početno stanje bez prihvaćene izmjene još nema zapis dovoljan za predaju.                                                                        |
| Rad u izradi ili otvoren za doradu | Poslužitelj prihvati izmjenu koja se nastavlja na važeću reviziju i zapis.                                                                 | Spremljena revizija             | Spremanje ne predaje rad. Ponovljeni isti upis s istim ključem ne stvara novu reviziju.                                                          |
| Spremljena revizija                | Poslužitelj prihvati zahtjev za predaju određene revizije prema uvjetima zadatka.                                                          | Zabilježen zahtjev              | Baza bilježi vrijeme zahtjeva. Sam zahtjev još ne zatvara rad. Naknadna izmjena ne ulazi u taj pokušaj.                                          |
| Zabilježen zahtjev                 | Zahtjev još vrijedi, a otisak spremljenog teksta tog rada i autora odgovara traženoj reviziji. Stanje zapisa nastanka ne odlučuje (R-203). | Zabilježena predaja             | Poslužitelj zatvara zapis za nove izmjene. Dok nema priložene potpisane potvrde, studentov upit o predaji vraća `ceka`.                          |
| Zabilježena predaja                | Zapis nastanka je potvrđen i poslužitelj priloži potpisanu potvrdu predaje.                                                                | Potvrđena predaja (`potvrdeno`) | Student može preuzeti potvrdu. Ponovljeni zahtjev za istu važeću predaju ne stvara drugi primjerak.                                              |
| Potvrđena predaja                  | Student povuče rad dok traje važeći rok, povlačenje je dopušteno i nije dosegnuta granica od pet povlačenja po radu.                       | Povučena predaja                | Rad se opet može uređivati. Prvotna predaja i povlačenje ostaju u povijesti. Novi pokušaj može početi i dok se potvrda povlačenja tek potpisuje. |
| Važeća predaja                     | Nastavnik rada vrati cijeli rad na doradu uz obvezan komentar.                                                                             | Vraćeno na doradu               | Student može uređivati rad. Vraćena predaja ostaje u povijesti i ne može se zatim povući.                                                        |
| Povlačenje ili povrat na doradu    | Student ponovno zatraži predaju dok uvjeti zadatka to dopuštaju.                                                                           | Novi pokušaj                    | Ista revizija može dobiti novu potvrdu. Potvrda povučene predaje time ne postaje ponovno važeća.                                                 |

**Rok dorade.** Ako je redovni rok prošao i zakašnjela predaja nije dopuštena, još važeći rok dorade može omogućiti novi pokušaj. Sam povrat bez takvog roka ne jamči novu predaju. Odluku donosi poslužitelj prema uvjetima konkretnog rada.

**Izmjena uvjeta prije dovršetka.** Ako je u međuvremenu postala obvezna izjava, raniji zahtjev bez potrebne izjave ne može se dovršiti. Nakon potvrde izjave student može otvoriti novi pokušaj. Zamijenjeni zahtjev ostaje nevažeći.

[Popis zadataka i stanje predaje](../../server/contracts/routes/student.ts) odgovaraju na različita pitanja. Popis može pokazati `submitted` čim postoji važeća zabilježena predaja. Upit o potvrdi razlikuje `ceka` i `potvrdeno`. Vrijednost `none` ne isključuje ranije povlačenje. [Povijest pokušaja](../../server/contracts/routes/submissions.ts) čuva redoslijed. Nastavnik može otvoriti [ranije vraćenu inačicu](../../server/contracts/routes/teacher-submission-versions.ts). Povučena predaja nije dostupna tim putem. Kad je ista revizija predana više puta, upit po reviziji vraća posljednji odgovarajući pokušaj.

## Prijelazi pri spremanju odsječka

Za provjeru novog ključa poslužitelj čita reviziju rada, otisak posljednjeg odsječka, posljednji redni broj događaja i otisak sadržaja. U praznom nizu prethodnika nema i prvi događaj ima broj 1. Redni broj opisuje slijed u zapisu. Iz njega se ne može utvrditi kada je pojedini autor pisao.

Za inače valjan zahtjev primjenjuje se prvi odgovarajući redak. U prva četiri slučaja nema upisa u spremište ni pokušaja potvrde promjene u bazi.

| Uvjet za novi ključ                                                                    | Ishod provjere                                       | Sljedeće stanje                                                                                                            |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Polazna revizija različita je od trenutačne.                                           | `stale_base`                                         | Rad ostaje na zatečenoj reviziji.                                                                                          |
| Prethodnik se razlikuje od posljednjeg odsječka.                                       | `chain_conflict`                                     | Niz ostaje bez novog odsječka.                                                                                             |
| Početni broj događaja manji je ili jednak posljednjem broju.                           | `invalid`                                            | Niz ostaje nepromijenjen čak i ako se sadržaj podudara.                                                                    |
| Početni broj preskače događaj ili se početni otisak sadržaja razlikuje od spremljenog. | `not_continuous`                                     | Poslužitelj ne popunjava prazninu.                                                                                         |
| Revizija, prethodnik, sljedeći broj i sadržaj odgovaraju.                              | Nastavljaju se ostale provjere i postupak spremanja. | Tek prihvat u bazi pomiče reviziju i kraj niza. Ako u međuvremenu stigne druga izmjena, prihvat i dalje može biti odbijen. |

**Trag nemogućeg prijelaza (R-194).** Redci ove tablice nalaze se na [jednom mjestu u kodu](../../server/domain/forensics/evidence-transition.ts). Zastarjela revizija redovit je sukob, primjerice nakon rada na drugom uređaju, i ne ostavlja trag. Ostala tri odbijanja uz točnu reviziju znače da se zapis na uređaju i na poslužitelju ne slažu. Za njih baza [u zasebnom retku](../../db/main/tests/596-refused-transition.sql) čuva rad, reviziju, vrstu i vrijeme prvog odbijanja, bez sadržaja i bez osobe. Redak bilježi kvar evidencije: rad, spremljeni niz i odgovor ostaju isti, a predaja je i dalje moguća. Ako upis tog retka ne uspije, odgovor se ne mijenja, a kvar dolazi u dojave poslužitelja.

Kad je ključ poznat, postupak vodi prema izvornoj potvrdi čak i ako je rad u međuvremenu napredovao. Za isti opis i isti otisak primljenih bajtova ishod je `duplicate`. Različit opis vodi u `idempotency_conflict`, a isti opis uz različit otisak u `invalid`. Nijedan od tih ishoda ne dodaje odsječak.

## Provjera već spremljenog niza

| Provjera                | Dopušten nastavak                                                                                             | Ako uvjet nije ispunjen                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Veza odsječaka          | Svaki odsječak pripada istom radu i navodi otisak prethodnika. Prvi nema prethodnika.                         | `document_mismatch` ili `predecessor_mismatch` prekida provjeru na tom odsječku.                                                          |
| Slijed i sadržaj        | Sljedeći broj raste za jedan, a početni otisak sadržaja odgovara prethodnom završnom otisku.                  | Provjera veza bilježi preskok (`gap`), povratak ili ponavljanje broja (`regression`) i zasebno prekid sadržaja. Mogu se pojaviti zajedno. |
| Kraj provjeravanog niza | Za neprazan niz moraju odgovarati i broj odsječaka i završni otisak. Samo prazan niz ima praznu oznaku kraja. | `head_mismatch` znači da traženi niz nije potvrđen.                                                                                       |

Uspješna provjera veza sama po sebi ne jamči neprekinut zapis. Obnova s podudarnim završnim sadržajem preko praznine (`match_across_gaps`) znači da zapis nije potpun. Predaja se zbog toga ne odbija, a potvrda se ne potpisuje dok zapis nije potvrđen. Ako sačuvani zapis prikazuje nemoguć prijelaz, provjerava se kvar evidencije. Iz njega se ne smije izvesti zaključak na štetu studenta.

## Sukob, nedostupnost i kvar zapisa

| Kada                                   | Odgovor                                                      | Što dalje                                                                                                                                                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spremanje nove izmjene                 | HTTP 409 `stale_base`, `chain_conflict` ili `not_continuous` | Uzroci su redom zastarjela polazna revizija, pogrešan prethodni odsječak ili prekid u redoslijedu ili sadržaju. Provjerite trenutačno stanje prije novog upisa. Odbijeni upis ne dokazuje kvar već spremljenog zapisa.                                                                  |
| Predaja                                | HTTP 409 `stale_revision` ili `already_requested`            | Provjerite koju reviziju poslužitelj ima i koju je pokušaj već obuhvatio. Druga revizija ne može zamijeniti onu iz važećeg zahtjeva.                                                                                                                                                    |
| Provjera prije bilježenja predaje      | HTTP 409 `blocked`                                           | Samo kad poslužitelj nema spremljen tekst te revizije, pa odlučuje zapis: nema ga (`no_evidence`), ne podudara se (`record_mismatch`), prekinut je (`record_discontinuous`) ili odsječak nema potpis (`segment_unsigned`). Kad je tekst spremljen, stanje zapisa ne zaustavlja predaju. |
| Predaja ili potpisivanje               | HTTP 503 `unavailable`                                       | Provjerite stanje istog pokušaja prije ponavljanja. Uz `stage: signing` predaja je zabilježena i vrijedi, a potvrda još čeka (`ceka`). Ponovljeni zahtjev ne stvara drugu predaju.                                                                                                      |
| Čitanje sljedeće stranice reprodukcije | HTTP 409 `record_changed`                                    | Poslužitelj više ne može potvrditi traženi dio zapisa prema oznaci `head`. Krenite od prve stranice. Sam rast zapisa ne smeta dok raniji dio i dalje odgovara toj oznaci.                                                                                                               |
| Čitanje reprodukcije                   | HTTP 503 `unavailable`                                       | Ako se stranica ne može provjeriti, poslužitelj je ne vraća djelomično. Sam odgovor ne razlikuje sve moguće uzroke, uključujući nedostupno spremište.                                                                                                                                   |

**Praznina u reprodukciji.** Ako postoji odgovarajuća spremljena kontrolna točka, od nje se može nastaviti prikaz. Događaji unutar praznine ostaju nepoznati. [Odluka D-81](https://github.com/danielrisavi77-create/Ductus/blob/main/docs/DECISIONS.md) predviđa da sama praznina ne zaustavlja predaju. Tako radi i [postupak predaje](../../server/evidence/submission.ts): predaja se bilježi iz spremljenog teksta, a [provjera zapisa](../../server/evidence/submission-decision.ts) odlučuje samo o tome može li se potvrda potpisati.

**Nemoguć slijed u pohranjenom zapisu** treba prijaviti kao kvar evidencije. Primjer je potvrda pridružena drugoj reviziji od one u zahtjevu. Dok se nesklad ne razjasni, iz spornog dijela ne treba izvoditi zaključke o radu. Kvar, praznina i odbijeni zahtjev ne govore tko je pisao niti opravdavaju nepovoljan zaključak o studentu. Tablica ne jamči da svaki prikaz već otkriva sve takve slijedove.

## Naknadna provjera već zabilježene predaje

[Rezultat naknadne provjere](../../server/contracts/routes/submission-reconstruction.ts) čita student za važeću predaju. Nastavnik tim upitom ne može čitati studentov rezultat.

| Prije                        | Ishod provjere                                                                                      | Poslije                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Rezultat se čeka (`pending`) | Spremište trenutačno ne može vratiti odsječak ili je provjera nedostupna.                           | Ostaje `pending`. Poslužitelj ponavlja provjeru.                                                     |
| `pending`                    | Otisak obnovljenog sadržaja odgovara otisku predaje.                                                | `verified` potvrđuje podudaranje sadržaja u opsegu provjere. Iz njega se ne može utvrditi autorstvo. |
| `pending`                    | Otisci se razlikuju ili provjera utvrdi nevaljan zapis iz kojega ne može potvrditi traženi sadržaj. | `mismatch` označuje nesklad. Predaja, potpisana potvrda i vrijeme predaje ostaju nepromijenjeni.     |

**Potvrda nakon provjere (R-203).** Ako predaja u trenutku zahtjeva nema potpisanu potvrdu, a radnik zatim potvrdi zapis nastanka, radnik sam potpisuje istu potvrdu v2 i prilaže je predaji; student ne mora ponoviti zahtjev. Do tada stanje ostaje `ceka`. Vrijeme predaje je vrijeme zahtjeva, a `signedAt` vrijeme potpisa. Zapis koji nije potpun ili nije čitljiv na taj način ne dobiva potvrdu.

**Stanje zapisa (R-203).** Uz ishod sadržaja poslužitelj u zasebnom retku čuva stanje zapisa nastanka. Predaja se zbog njega ne mijenja.

| Stanje        | Što znači                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `complete`    | Zapis je pročitan do kraja, neprekinut je i daje predani sadržaj.                                                                                            |
| `incomplete`  | Dio zapisa nije potvrđen. Redak nosi vrijeme od kojega do kojega.                                                                                            |
| `unreadable`  | Zapis se ne može pročitati ili ne pripada predanom radu. Ovamo prelazi i provjera koja ne uspije 72 puta, najviše jednom na sat, pa stanje ne čeka zauvijek. |
| `unavailable` | Pokušaj provjere nije uspio. Provjera se ponavlja.                                                                                                           |

Nijedno stanje ne govori zašto je zapis takav niti tko je pisao. Ugovor ga još ne vraća.

Primjer je povlačenje prvog pokušaja pa nova predaja revizije 1. U povijesti su prva predaja, njezino povlačenje i druga predaja. Druga predaja počinje s vlastitim rezultatom `pending`, čak i ako je za prvu zabilježen `mismatch`. Nakon povlačenja ili povrata bez nove važeće predaje upit ne vraća raniji rezultat.

## Gdje se prijelazi provjeravaju

- [Ugovori spremanja, predaje i reprodukcije](../../server/contracts/routes/evidence.ts), [spremanje i sukobi](../../server/evidence/service.ts) i [provjere HTTP odgovora](../../server/http/evidence-commit.test.ts).
- [Postupak predaje](../../server/evidence/submission.ts), [vrijeme i ponavljanje zahtjeva](../../db/main/tests/060-submission-request.sql), [veza predaje i revizije](../../db/main/tests/061-submission.sql), [zatvaranje zapisa](../../db/main/tests/064-submission-closes-package.sql) i [potvrda](../../db/main/tests/067-submission-receipt.sql).
- [Povlačenje](../../db/main/tests/205-submission-withdrawal.sql), [povrat na doradu](../../db/main/tests/206-work-return-for-revision.sql), [pravila važećeg pokušaja](../../db/main/migrations/20261220910000_submission_attempt_state_checks.sql) i [provjere rokova i zamjene zahtjeva](../../db/main/tests/294-submission-attempt-states.sql).
- [Razlozi za odbijanje predaje](../../server/evidence/submission-decision.test.ts), [obnova iz kontrolne točke](../../server/evidence/evidence-reconstruction-checkpoint.test.ts), [čitanje stranica](../../server/evidence/replay.test.ts), [naknadna provjera](../../server/evidence/submission-verdict.test.ts) te [ista revizija u dva pokušaja](../../db/main/tests/262-submission-reconstruction.sql).
- [Predaja bez obzira na stanje zapisa](../../server/evidence/submission-recorded-first.test.ts) i [stanje zapisa u bazi](../../db/main/tests/590-submission-recorded-first.sql).
- [Redoslijed provjera novog ključa](../../server/evidence/service.test.ts), [tablica prijelaza](../../server/domain/forensics/evidence-transition.test.ts), [veze, završna oznaka i ponavljanje zahtjeva](../../server/domain/forensics/evidence-chain-v2.test.ts) i [provjere za različite nizove](../../server/domain/forensics/evidence-chain-v2.property.test.ts).
