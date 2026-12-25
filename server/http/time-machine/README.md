# server/http/time-machine

## Što radi

Vraća provjerenu snimku revizije i razliku između dviju poslanih revizija. Za predani rad jedna revizija nosi i `sameAsSubmitted`: ima li isti kanonski tekst kao predana (PRIKAZ-RADA-SRV-POLJA). Klijent popis dobiva iz postojeće rute `work.versions.get`.

Snimka se provjerava prema vrsti rada (`verifyWorkSnapshot`). Slajdovi nose `documentKind` i `workKind`, tablica samo `workKind`, a tekstualni rad nema nijedno od tih polja (bez polja znači tekst). Usporedba postoji samo za tekst: za slajdove i tablice je 422 `invalid_input`, jer ugovor razlike poznaje samo blokove teksta.

## Tko ga zove

`server/server.ts` montira detalj za vlasnika rada, svakog sadašnjeg člana tima zajedničkog dokumenta (D-342; isti odgovor kao nositelju) i aktivnog mentora. Mentor može otvoriti predaju i verzije koje je student poslao kao odgovor na zahtjev za doradom.

## Koje podatke dira

Čita postojeće kontrolne točke i potvrdu predaje kroz sesiju pozivatelja. Verziju poslanu na pregled vezuje uz hash iz provjerenog nepromjenjivog segmenta. Postojeći RPC-i bilježe mentorovo čitanje. Hash predane verzije za mentorovu raniju verziju dolazi iz istog provjerenog lanca segmenata, a ne iz novog čitanja predanog teksta. Zato se ne bilježi čitanje koje mentor nije napravio.

## Što izvozi

`createWorkVersionRouteFor` povezuje detalj sa sesijom i spremištem evidencije.

## Što ne smije uvoziti

Upotrebljava javna sučelja područja iz [Karte servera](../../../docs/server-map.md).
