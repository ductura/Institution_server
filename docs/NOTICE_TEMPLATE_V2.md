# Predložak studentske obavijesti 2

## Ugovor promjene

Izvor: vlasnikov zahtjev od 14. prosinca 2026. za usklađivanje studentskih obavijesti s radnim ocjenama i rubrikama, uz očuvanje potvrđivanja. Povezani dokaz je [web PR #2223](https://github.com/ductura/Institution_front_web_chrome/pull/2223); njegovi odgovori poslužitelja su simulirani.

**Invarijanta:** nova potvrda veže upravo prikazani predložak i sadržaj trenutačne verzije zadatka. Poslužitelj i preglednik koriste predložak 2. Potvrda druge verzije predloška ili drukčijeg sadržaja ostaje odbijena. Postojeće potvrde trenutačne verzije zadatka ostaju valjane, sa svojim izvornim vremenom, predloškom i otiskom; nijedan zapis ne prepisuje se i ne traži se nova potvrda samo zbog ove promjene.

**Mjesta:** konstante u `server/domain/notice/fingerprint.ts` i `server/institution/acknowledgment-body.ts`; aktivni primjeri odgovora `student.notice.get`; odgovor lokalnog probnog poslužitelja u `packages/test-fakes/dev-server/institution-routes.ts`; pripadajući testovi. Algoritam otiska, SQL, ugovor tijela potvrde, prava pristupa i provjere prije slanja ostaju isti.

**Stvarni pozivatelj:** web `readStudentNotice` provjerava verziju iz `GET /api/v1/student/assignments/{assignmentId}/notice`. Nakon označenog okvira i izričite potvrde `acknowledgeNotice` šalje verziju zadatka i otisak na `POST /api/v1/institution/assignments/{assignmentId}/acknowledgment`.

**Poznate granice:** stari i novi frontend/poslužitelj ne mogu se proizvoljno miješati. Novi frontend uz stari poslužitelj odbija učitani predložak; stari frontend uz novi poslužitelj također odbija učitavanje, a već otvorena stara obavijest dobiva 409 pri potvrdi. To je postojeće zatvaranje na neslaganje, ne razlog za uklanjanje provjere.

**Što bi ovaj PR moglo oboriti na QA-i?:** različite konstante između čitanja i potvrde; prihvaćena potvrda starog prikazanog predloška pod novim; izmijenjen ili obrisan postojeći zapis; nova potvrda za istu verziju mijenja vrijeme; novi broj verzije zadatka nasljeđuje staru potvrdu; povijesni zlatni otisci više se ne mogu ponovno izračunati.

## Provjera

- Zadržati sve povijesne zlatne otiske predloška 1 i dodati zajednički zlatni otisak za predložak 2.
- Provjeriti da HTTP čitanje navodi predložak 2 i čuva postojeće vrijeme potvrde.
- Provjeriti da potvrda koristi aktivni predložak, a otisak drugog predloška ostaje 409 bez zapisa.
- Provjeriti stvarnu bazu samo lokalnim sintetičkim fixtureima: potvrda predloška 1 ostaje valjana, novi predložak ne prepisuje je, a nova verzija zadatka zahtijeva svoju potvrdu.
- Pokrenuti ciljane jedinične i HTTP testove, provjeru tipova i stil zahvaćenih datoteka.

## Rezultati lokalne provjere

Radna grana polazi od poslužiteljskog `main` commita `5b4aa35c2d9361c3e046ac7d08897d9dd18a83b5`. Nije objavljena ni spojena.

| Provjera                                                                     | Rezultat                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Jedinični testovi otiska, potvrde, čitanja, ugovornih primjera i poveznica   | 75 prolazi u 6 datoteka.                                                                                                                                                                                                       |
| HTTP testovi čitanja i potvrde, s izmišljenim odgovorima baze                | 29 prolazi u 2 datoteke.                                                                                                                                                                                                       |
| Lokalni probni poslužitelj, `ugovori-api.test.ts`                            | 7 prolazi; verzija prikazane obavijesti dolazi iz aktivne poslužiteljske konstante.                                                                                                                                            |
| ESLint zahvaćenih TypeScript datoteka                                        | Prolazi bez upozorenja.                                                                                                                                                                                                        |
| Povijesni test otiska u svojem `tsconfig.ductus-tests.json` projektu         | Bez pogrešaka tipova.                                                                                                                                                                                                          |
| Puna provjera tipova i zajednička ciljana provjera HTTP/probnog poslužitelja | Proces je zaustavljen u okruženju s izlazom 137; to nije potvrđen prolaz.                                                                                                                                                      |
| PostgreSQL                                                                   | Nije dostupan na `127.0.0.1:54329`: pet postojećih testova zaustavlja se pri povezivanju. Dodana su dva slučaja za nepromjenjivost i valjanost potvrda predložaka 1 i 2; čekaju izvršavanje uz lokalni PostgreSQL ili u CI-ju. |

Ciljana stroga provjera tipova za obje promijenjene produkcijske konstante i test porta potvrđivanja također je prošla bez pogrešaka. To ne zamjenjuje neizvedenu punu provjeru.

Ukupno je prošlo 111 testova. Zlatni otisak istog sintetičkog sadržaja pod predloškom 2 je `5679692eabf6343babc36a6a26ac6639ee28034a02535f21ebbcb189f4366a77`; povijesni otisci ostaju u testovima. Nije izvršena migracija niti pristupljeno stvarnim studentskim podacima.

## Uvođenje

Spajanje i objava nisu odobreni ovim radom. Nakon odobrenja frontend s usklađenim tekstovima i ovaj poslužitelj uvode se kao povezana promjena, uz provjeru verzije 2 na obje strane i osvježavanje već otvorenih stranica. Ne primjenjuje se migracija i ne mijenjaju se postojeće potvrde. Povratak na verziju 1 također mora biti usklađen na obje strane; već zapisane potvrde ostaju neizmijenjene.
