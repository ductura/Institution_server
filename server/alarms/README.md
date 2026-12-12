# server/alarms

Alarmi spremnosti (Ductus `src/server/alarms`), preneseni s kopijom backenda.

## Što radi

- `readiness-alarms.ts`: `createAlarmTracker` pretvara izvještaje spremnosti u upise alarma (otvaranje, osvježavanje, zatvaranje) i javlja prijelaze `AlarmEvents` (`opened` kad se otvaranje stvarno upiše, `closed` kad spremište potvrdi zatvaranje objavljenog alarma, `settle` uz svaki izvještaj).
- `readiness-store.ts`: upis u `identity.ops_alarm` preko RPC-a; `readinessAlarms` je kanal bez dojave.
- `alarm-notifier.ts` (NF-O-ALARMI-DOJAVA-SRV): dojava izvan aplikacije. E-pošta svim adresama operatera kad se alarm otvori i kad se zatvori; najviše jedan krug poruka po alarmu u prozoru (`ALARM_NOTICE_INTERVAL_MINUTES`, zadano 15). Promjena unutar prozora se ne gubi: čuva se zadnje stanje alarma i krug koji je dužan ide na prvom izvještaju nakon prozora, pa alarm koji treperi šalje jednu poruku po prozoru, a zatvaranje koje je zadržano ipak stiže. Neuspješan krug ponavlja se nakon prozora, najviše 3 puta. Poruka nosi samo vrstu alarma i vrijeme, nikad osobu, ustanovu, adresu ni tekst greške.
- `readiness-alarms-for.ts`: `readinessAlarmsFor(env)` sastavlja kanal poslužitelja (upis + dojava); još nije montiran: `server/http` i `server/server.ts` ne smiju uvoziti `server/alarms` (područje je u „Kopirane mape izvan karte”, `docs/server-map.md`), pa montiranje (poziv `readinessAlarmsFor(process.env)`, `observe` uz svaki izvještaj spremnosti, `alarmNoticeProblems` u provjeri pri pokretanju) čeka odluku orkestratora o karti.

## Postavke

`ALARM_NOTICE_RECIPIENTS` i `ALARM_NOTICE_INTERVAL_MINUTES` ([server/settings](../settings/README.md)). Bez adresa, ili dok je slanje e-pošte isključeno (nema `EMAIL_API_KEY` ni prijenosnika pružatelja, [docs/pogon/posta.md](../../docs/pogon/posta.md)), ništa ne izlazi.

## Poznate granice

Prigušivanje je po procesu: više replika javlja svaka svoj prijelaz, a nakon ponovnog pokretanja alarm koji još traje javlja se ponovno. Jedinstvena dojava po alarmu u svim replikama traži povratnu vrijednost iz `identity.raise_ops_alarm` (migracija), što ovaj zadatak ne radi.
