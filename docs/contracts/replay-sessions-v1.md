# Sesije pisanja u reprodukciji v1

**Status: ugovor zadatka REPRO-SESIJE-SRV** (`reprodukcija-granice-sesija-srv`, `Risk: critical`, evidencija). Izvor je nalog orkestratora na Ductus#2064 (c.7538405233): Daniel 9. 12. 2026. („želim sve”), reprodukcija mora znati sesije pisanja (D-239). Ugovor je aditivan i unatrag kompatibilan: jedno novo neobavezno polje u odgovoru postojeće rute `evidence.replay.post`; nijedno postojeće polje, bajt segmenta, potpis ni pisanje evidencije se ne mijenja. API 1.256.0.

Kod:

- migracija `db/main/migrations/20261221800000_replay_sessions.sql` (samo čitanje: `app.read_replay_sessions` i pomoćna `app.replay_segment_sessions`);
- pgTAP `db/main/tests/327-replay-sessions.sql` i redci u `030-institution-access-matrix.sql`;
- priključak baze `server/database/replay-source.ts` (`createReplaySessionReader`, `sessionsResult`), popis čitanja rada `server/database/access-log/work-read-paths.ts`;
- izvođenje sesija `server/evidence/replay.ts` (`sessionsOf`, `readReplayPage`), HTTP rub `server/http/evidence-replay.ts`;
- ruta `server/contracts/routes/evidence.ts`, vektori `server/contracts/vectors/evidence.replay.post.json`;
- lažni dev server `packages/test-fakes/dev-server/evidence-routes.ts`.

## Polje `sessions`

`POST /api/v1/evidence/replay` (`evidence.replay.post`), odgovor 200, novo neobavezno polje:

```json
"sessions": [
  { "number": 1, "firstIndex": 0, "lastIndex": 9, "startedAt": "2026-10-14T09:00:00.000Z", "endedAt": "2026-10-14T09:41:00.000Z" },
  { "number": 2, "firstIndex": 10, "lastIndex": 14, "startedAt": "2026-10-15T08:02:00.000Z", "endedAt": "2026-10-15T08:30:00.000Z" }
]
```

- Sesija je niz uzastopnih segmenata zapisa koji nose isti `sessionId` klijenta, odnosno jedno otvaranje rada (`evidence.open`). Nova sesija počinje na prvom segmentu i na svakom segmentu čiji se `sessionId` razlikuje od prethodnog; isti `sessionId` nakon druge sesije je nova sesija.
- `number`: redni broj od 1, redom lanca.
- `firstIndex`, `lastIndex`: prvi i zadnji indeks segmenta sesije u cijelom zapisu (isti indeks kao `from`), uključivo.
- `startedAt`, `endedAt`: cijela UTC minuta u kojoj je **poslužitelj** prihvatio prvi, odnosno zadnji segment sesije (`evidence.segment.accepted_at`), u obliku `acceptedAt` potvrde (`YYYY-MM-DDTHH:MM:00.000Z`). Vrijeme klijenta (`observedStartedAt`, `observedEndedAt`) se ne koristi.
- Popis pokriva cijeli zapis do `head` prve stranice i šalje se **samo na prvoj stranici** (`from: 0`); svaka kasnija stranica i zapis bez segmenata imaju `sessions: []`. Klijent popis čuva s prvom stranicom, jer su kasnije stranice vezane za njezin `head`.
- Polje je neobavezno u ugovoru zbog klijenata starijih verzija; ovaj poslužitelj ga šalje uvijek.
- `sessionId` klijenta ne izlazi kroz ovo polje (ostaje samo ondje gdje već jest, u bajtovima segmenta).

## Pristup i dosljednost

- Iste osobe i isti presjek predaje kao `app.read_replay_source`: student vlasnik i nastavnik zadatka (C-23); svi ostali dobivaju isto što i za nepostojeći rad (404 rute). Vlasnik i nastavnik dobivaju iste bajtove (PRODUCT §5 pravilo 5). Nastavnikovo čitanje upisuje se u `audit.access_log` kao `replay`, vlasnikovo ne.
- Od migracije `20261229200000` (pgTAP `543`) čitanje sesija i čitanje razrješenja (`app.read_replay_resolutions`) uspoređuju glavu zapisa sa zadnjim segmentom, kao `app.read_process_summary_source`; kad se razlikuju, odgovor je bez redaka.
- Sesije se čitaju nakon popisa zapisa i razrješenja. Ako segmentu s popisa nedostaje redak, zapis se ponovno čita: zapis koji više ne drži `head` daje 409 `record_changed`, inače 503. Neispravan redak (hash, `sessionId`, vrijeme izvan oblika minute, dvostruki segment) daje 503; nikad stranicu bez sesija.
- `app.replay_segment_sessions` izvršava samo `ductus_identity` (vlasnik `ductus_evidence`), `app.read_replay_sessions` samo `ductus_app` (vlasnik `ductus_identity`); ustanova dolazi iz sesije, nikad iz parametra. Nijedna tablica ni pravo na tablici se ne mijenja.

## Granice (D-239)

- Iz vremena se ne računa brzina, pauza, trajanje pisanja ni ritam; ugovor daje samo granice sesija i minutu prihvaćanja na poslužitelju. Prikaz (WEB) ne smije iz njih izvoditi mjeru osobe (PRODUCT §5 pravilo 4).
- Vrijeme prihvaćanja je vrijeme kad je segment stigao na poslužitelj, ne točan početak tipkanja: segment napisan bez veze stiže kasnije, pa sesija tada počinje kasnije nego što je student počeo.
