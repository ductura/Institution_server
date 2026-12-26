# Nadzor: greške i dostupnost

Izvor: Ductus `docs/backend/baza-i-pogon.md` §4.9 (DAN-1567; kontekst DAN-184, DAN-255). Dva kanala i pet alarma. Račun, DSN i primatelji upozorenja su Danielovi; ovdje je samo ono što kod radi.

## 1. Greške (GlitchTip EU ili Sentry)

`server/log/error-report.ts` šalje jedan Sentry envelope po skupini greške na DSN iz varijable `SENTRY_DSN`, običnim `fetch` pozivom, bez nove ovisnosti. Radi za GlitchTip i Sentry jednako.

- **Bez `SENTRY_DSN` (nepostavljen ili prazan, kako ga Render ostavlja) modul ne radi ništa i ne otvara vezu.** Neispravan DSN (ne `https://ključ@host/projekt`) zaustavlja pokretanje, a poruka imenuje samo varijablu (`server/settings/error-report.ts`).
- **Oblik DSN-a:** samo `https://ključ@host/projekt`, bez porta i bez prefiksa putanje. Za GlitchTip EU i Sentry je to dovoljno; DSN GlitchTipa na vlastitom poslužitelju s portom (`host:8443`) ili putanjom (`host/sub/1`) zasad zaustavlja pokretanje.
- **Što se šalje:** zatvoreni kodovi `origin`, `errorClass` i `site`, verzija izdanja (`SERVER_VERSION`) i okolina (`production`, `staging`, `development`). To je ekvivalent `sendDefaultPii=false` i `beforeSend` koji odbacuje tijela. Nema poruke, stoga, zahtjeva, zaglavlja, korisnika ni slobodnog teksta; vrijednost izvan zatvorenog popisa zamjenjuje se s `other` ili `unknown` prije slanja.
- **Odakle dolazi:** neuhvaćene greške procesa (`server/log/uncaught.ts`, opcija `raise`; proces prije izlaska s 1 čeka slanje najviše 3 s) i prijava grešaka preglednika (`POST /api/v1/client-error`, `server/http/client-error.ts`; `origin` je `client_<vrsta>`, `site` je `page:<kod stranice>`).
- **Najviše jednom po skupini:** ista skupina (`origin`, `errorClass`, `site`) šalje se najviše jednom po prozoru `UNCAUGHT_WINDOW_MS` (1 min).
- **Zajednički proračun klijenta:** najviše 15 envelopea `client_*` po prozoru `UNCAUGHT_WINDOW_MS` za sve klijentske skupine zajedno; procesne skupine (`uncaught_exception`, `unhandled_rejection`) ne troše taj proračun i šalju se uvijek.
- **Pad slanja ne ruši poslužitelj:** greška mreže, rok od 3 s i odbijanje se odbacuju bez traga; odgovor `204` na `client-error` se ne mijenja.
- Granice: spajanje skupina na `identity.ops_alarm` i slanje s weba mimo `client-error` (DAN-1568) nisu dio ovoga.

## 2. Dostupnost

Već postoji i ovdje se ne mijenja: workflow `.github/workflows/ready-probe.yml` i `scripts/uptime/` ([README](../../scripts/uptime/README.md)), aktivni kad je postavljena varijabla repoa `READY_URL`. Alternativa je uptime monitor u GlitchTipu.

## 3. Pet alarma iz §4.9

Pet alarma (e-pošta i push) navodi §4.9; [OPERATIONS.md](../OPERATIONS.md) ih još ne opisuje, a SLO-ovi („potvrda potpisana unutar N minuta”, „korijen žigosan do 02:00”) čekaju svoje korake plana:

1. backlog `pending_signature`;
2. neuspjeli dnevni korijen ili žig;
3. neuspjeli backup ili replikacija bucketa;
4. disk, istek TLS-a i broj veza na bazi;
5. vanjski uptime monitor (kanal 2 gore).

Kanal 1 ne zamjenjuje nijedan od njih: javlja greške koda, ne stanje infrastrukture.

Uz njih, zapisi razine `error` u logu koje treba pratiti dok ne dobiju svoj kanal (SIG-ODJAVA-SRV): `session_close_failed` (odjava nije zatvorila sesiju u bazi; slijedi ponovni pokušaj), `session_close_abandoned` (ponovni pokušaji su iscrpljeni) i `session_close_retry_dropped` (red ponovnih pokušaja je pun).

## 4. Dostupnost stranica reprodukcije

U postojećem operatorskom čitanju `GET /api/v1/ops/events` odaberi vremenski prozor do 24 sata i prođi sve stranice prema vrijednosti `next`. Izdvoji događaje `traffic.request` s metodom `POST` i zasebno zbroji statuse za `/api/v1/evidence/replay` i `/api/v1/evidence/team-changes`. Za zbroj koristi samo predložak rute, metodu i status. Čitanje zahtijeva postojeće operatorske ovlasti i konfigurirane baze zapisa za pisanje i čitanje.

Za svaku rutu udio tehnički nedostupnih odgovora je broj odgovora 503 podijeljen sa zbrojem odgovora 200 i 503. Prazan nazivnik znači da nema podataka. Odgovore 401, 404, 409 i 422 zadrži odvojeno od tog omjera. Prozor u kojem zapisi nisu dostupni ili su nepotpuni ne prikazuj kao razdoblje bez grešaka.

Ovaj omjer mjeri odgovore po zahtjevu za stranicu. Obuhvaća i pokušaje ponovnog čitanja, a ne razlikuje uzroke 503 niti vidi izgubljene sesije ili neslaganje koje otkrije preglednik. Za ovaj signal još nisu određeni SLO, dopušteni udio pogrešaka ili uvjet za stanku znakova.

## 5. Što ostaje Danielu

- račun GlitchTip EU ili Sentry i projekt;
- `SENTRY_DSN` u Renderu ([DEPLOY.md](../DEPLOY.md));
- uptime monitor u GlitchTipu ili `vars.READY_URL`;
- tko prima upozorenja.
