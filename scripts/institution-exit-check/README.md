# Izvanmrežna provjera izlaznog paketa ustanove

## Što radi

Provjerava odgovara li kopija paketa ustanove otisku manifesta iz zapisa izvoza. Podržava oblik `ductura-institution-exit-v1` koji piše [izvozni posao P02](../../server/http/institution-exit/job.ts). Zahtijeva svih 30 datoteka JSONL, uključujući prazne klase. Odbija dodatne ili izostavljene datoteke i simboličke poveznice u paketu.

## Tko ga zove

Imenovani primatelj na svojem računalu. Dovoljni su Node.js 24 i pouzdana kopija datoteke `index.ts` iz ove mape. Spremite program izvan paketa. Za provjeru odaberite lokalnu kopiju koju nitko ne mijenja.

1. Preuzmite očekivani `manifestSha256` za taj izvoz zasebnim pouzdanim putem od operatera. To je 64-znamenkasti heksadekadski niz s malim slovima. Ako ga očitate samo iz primljene mape, nemate neovisnu potvrdu da je to paket koji je operater izvezao.
2. U mapi s programom pokrenite sljedeću naredbu. Prvi argument je mapa koja sadržava `manifest.json`, `manifest.json.sha256` i `data/`. Drugi argument je zasebno dobiveni otisak.

```sh
node index.ts "$MAPA_PAKETA" "$OTISAK_IZVOZA"
```

| Izlazni kod | Ispis                  | Značenje                                                                                     |
| ----------- | ---------------------- | -------------------------------------------------------------------------------------------- |
| 0           | `OK`                   | Datoteke odgovaraju očekivanom manifestu.                                                    |
| 1           | `INVALID`              | Provjera nije uspjela. Provjerite dostupnost mape, oblik paketa i izvor otiska s operaterom. |
| 2           | `USAGE` i oblik poziva | Provjerite argumente naredbe.                                                                |

## Koje podatke dira

Samo čita. Uspoređuje otisak manifesta i pripadnu datoteku otiska. Manifest do 64 KiB provjerava u memoriji. Datoteke `data/class-01.jsonl` do `data/class-30.jsonl` čita u dijelovima i provjerava duljinu u bajtovima, broj redaka završenih LF-om i SHA-256. Ne ispisuje sadržaj, putanje, otiske ni oznake primatelja.

Provjera obuhvaća cjelovitost prijenosa. Potpunost podataka u izvornoj bazi, smisao redaka i mogućnost obnove traže zasebnu provjeru. Za prenosivi zapis jedne predaje služi drugi alat, `scripts/evidence-verify` s opcijom `--record`.

## Što izvozi

Samo izlazni kod i navedeni ispis. Za razvoj se iz korijena repozitorija pokreće `pnpm exec vitest run --project unit scripts/institution-exit-check`. Testovi izrađuju izmišljene podatke i pokreću zaseban proces s kopijom programa.

## Što ne smije uvoziti

Program ovisi samo o ugrađenim modulima Node.js. Ne treba poslužitelj, mrežu, bazu, konfiguraciju ni dodatne pakete. Testovi uspoređuju ogledni manifest s postojećim ugovorom poslužitelja.
