# Ductura · izolirani demo na Neonu

Ovaj profil služi samo za izmišljene podatke na ductura-staging.vercel.app.
Ne primjenjuje se na produkciju. Ulaz je infra/neon-demo/build.ts, a redovita
izgradnja i produkcijski Dockerfile ostaju nepromijenjeni.

## Odobrena revizija

Na glavnoj grani ove su datoteke arhivski primjer. Ne pokreći izgradnju,
provjere, osvježavanje ili objavu s glavne grane. Za pripremu koristi
isključivo čist izdvojeni radni primjerak odobrenog commita
`8511790cee0b35841bd98f3caa3ac3266fcb8cec` sa stablom
`4bdaea27618e5b6cc8013c1d3deb5b058802fbe3`. Ime grane može pokazivati na
drugi commit. Kod i svih 657 migracija glavne baze pripadaju API-ju
1.511.0 s osnove `fcb1f14638a9b90dc967a97b83f77487df80c220`.

Prije instalacije ili unosa podataka provjeri `git rev-parse HEAD`,
`git rev-parse "HEAD^{tree}"` i prazan `git status --porcelain` u novom
radnom primjerku. Pokreni `node scripts/db/migrations-ledger.ts` i potvrdi
657 migracija glavne baze, 14 baze zapisa i 5 pravne baze. Provjeri
`API_VERSION` u `server/contracts/version.ts`. Stani pri svakoj razlici.
Izvorni commit prethodi zaštiti dodanoj u arhivskoj kopiji pa je
provjera cijelog commita prije izvođenja nužna i za `--stanje`.

Ne stvaraj niti sinkroniziraj Render Blueprint radi provjere. Prvo
stvaranje može pokrenuti objavu čak i kad su automatske objave isključene.
Rad na arhivskoj kopiji ne odobrava promjenu baze ni objavu. Koraci u
nastavku odnose se isključivo na odobrenu reviziju i zasebno odobrenje
vlasnika za rad na izdvojenom probnom sustavu.

## Provjera na razvojnom laptopu

Iz korijena lokalnog API repozitorija pokreni ove naredbe.

```powershell
node infra/neon-demo/build.ts
node infra/neon-demo/check.ts
node infra/neon-demo/startup.ts
```

Check radi s privremenim lokalnim PostgreSQL poslužiteljem i jednokratnim
ključem. Programe uzima iz DUCTURA_PG_BIN_DIR (npr.
`C:/Program Files/PostgreSQL/16/bin`), a bez toga iz susjedne mape runtime. Startup provjerava pokretanje lokalnog
poslužitelja s probnim postavkama bez prijave. Nijedna od tih provjera
ne potvrđuje cijeli mrežni tijek prijave i spremanja.

## Pripremljeno stanje

Na demo grani već postoji demo_store.segment. Nemoj ponavljati store.sql.
Zapisuje se samo sadržaj demonstracijskih radova, najviše 2 MiB po segmentu.
Tablica je dio kvote glavnog projekta. Sadržaj ostaje nakon uspavljivanja.
Uloga spremišta smije čitati i dodavati retke. Provjerava se SHA-256.
Demo potvrde imaju vlastiti Ed25519 ključ i nisu produkcijske potvrde.
Privatni ključ nalazi se izvan repozitorija u zaštićenoj datoteci
state/neon-demo-key.dpapi na razvojnom računalu. U Neonu je samo javni ključ.
Ne objavljuj privatni ključ, pristupne podatke, datoteke iz state ni .env.

## Prijelaz probnog sustava na API 1.511.0

Grana staging/neon-demo-2212 zadržava šest probnih commitova s 17ab6913.
Odobreni kod i migracije dolaze iz fcb1f146. Migracije i poslužitelj
moraju biti iz iste verzije. Najprije potvrdi da je probni web kompatibilan
s oba poslužitelja. Pri neuspjeloj provjeri stani. Sačuvaj postojeće
ključeve i postavke servisa. Ne pokreći ponovno store.sql.

Skripta skriveno traži vlasničke URL-ove za ductura i ductus_legal
na izravnoj adresi Neona bez poolera. Zatim provjerava obje baze.
Baza zapisa nema novih migracija.

```sh
pnpm install --frozen-lockfile --ignore-scripts
node infra/neon-demo/osvjezi.ts --stanje
```

1. Na grani demo prije prijelaza mora biti 617 primijenjenih i točno
   40 novih migracija baze ductura. Za ductus_legal očekuje se svih
   pet primijenjenih. Provjeri popis verzija prema fcb1f146.
2. Pokreni `node infra/neon-demo/osvjezi.ts`. Kada zatraži povratnu
   točku, stvori novu granu `prije-1511-fcb1f146` iz trenutačnog stanja
   grane demo. Pričekaj da bude spremna i provjeri izvornu granu i vrijeme.
   Ako je ime već zauzeto, stani. Staru granu prije-2212 sačuvaj.
3. Potvrdi točno ime nove grane. Skripta vodi zaključanu migraciju i
   provjeru obiju baza. Uz javni ključ age koristi release:migrate
   sa šifriranom kopijom. Bez njega koristi migrate-locked.ts.
   Postupak se prekida na pogrešci i kada završna provjera spremnosti ne vrati 200.
4. Tek nakon uspjeha provjeri svih 657 verzija i objavi isti commit
   na postojećem probnom servisu. Provjeri /api/v1/ready, verziju API-ja,
   obje prijave, spremanje, predaju, potvrdu i ponovno otvaranje.

Ako migracija stane, zaustavi objavu i pregledaj stanje. Za povratak
sačuvaj verziju 17ab6913 i novu točku prije-1511-fcb1f146. Prije vraćanja
procijeni upise nastale nakon kopije jer se mogu izgubiti.

## Uvjeti za odvojeni probni deploy

- Koristi zaseban Render servis iz render.demo.yaml na planu Free, uz provjeru
  preostalih minuta izgradnje i prometa. Zadrži zadanu TCP provjeru kako
  periodični HTTP zahtjevi ne bi budili baze. Metrike se prikupljaju jednom na sat.
- Za svaku ulogu pripremi zasebnu nasumičnu lozinku kroz siguran kanal
  tek pri povezivanju sa servisom. Svih pet uloga počinje s NOLOGIN.
  U URL-u koristi izravni Neon endpoint i sslmode=verify-full prema demo.ts.
  APP_DATABASE_URL, AUTH_DATABASE_URL i DEMO_STORE_URL koriste bazu ductura
  i redom ductura_stg_app, ductura_stg_auth i ductura_stg_store.
  LEGAL_DATABASE_URL koristi ductus_legal i ductura_stg_legal.
  LOGS_DATABASE_URL koristi ductus_logs u drugom projektu i ductura_stg_logs.
- DEMO_ED25519_PKCS8 prima isključivo demo ključ u formatu PKCS8 DER base64url
  kroz Renderove tajne. Nemoj povezivati vlasničke račune ni AWS varijable.
- OIDC_CLIENT_SECRET mora odgovarati postojećoj testnoj prijavi. Zadrži
  postojeći issuer jer su uz njega vezani izmišljeni računi. Prelazak
  postojećeg servisa prijave na Free zasebna je promjena. Na Free planu
  nakon mirovanja provjeri prijavu i s mobitela jer buđenje može trajati
  dulje od vremena čekanja klijenta.
- Prije trajnog prebacivanja weba provjeri /api/v1/ready, prijavu studenta
  i nastavnika, spremanje i ponovno otvaranje probnog rada nakon ponovnog
  pokretanja. Za povratak zadrži staru adresu API-ja i stare baze. Ne briši
  stare usluge niti mijenjaj produkciju tijekom provjere.
