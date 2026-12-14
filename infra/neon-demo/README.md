# Ductura · izolirani demo na Neonu

Ovaj profil služi samo za izmišljene podatke na ductura-staging.vercel.app.
Ne primjenjuje se na produkciju. Ulaz je infra/neon-demo/build.mjs, a redovita
izgradnja i produkcijski Dockerfile ostaju nepromijenjeni.

## Provjera na razvojnom laptopu

Iz korijena lokalnog API repozitorija pokreni ove naredbe.

```powershell
node infra/neon-demo/build.mjs
node infra/neon-demo/check.mjs
node infra/neon-demo/startup.mjs
```

Check radi s privremenim lokalnim PostgreSQL poslužiteljem iz susjedne mape
runtime i jednokratnim ključem. Startup provjerava pokretanje lokalnog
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
