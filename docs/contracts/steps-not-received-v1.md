# Oznaka da raniji koraci nisu primljeni v1

**Status: ugovor zadatka OPORAVAK-SLANJA** (`Risk: critical`, evidencija). Kad student nastavi rad svojim tekstom nakon koraka koje njegov uređaj nije uspio predati, prekid ostaje vidljiv u zapisu. Ugovor je aditivan: jedno novo neobavezno polje u zahtjevu postojećih ruta. Nijedan bajt segmenta, potvrda, potpis ni format evidencije se ne mijenja. API 1.502.0.

Kod:

- migracija `db/main/migrations/20261229130000_evidence_steps_not_received.sql` (tablica `evidence.steps_not_received`, `app.commit_evidence_segment` s 12 argumenata);
- pgTAP `db/main/tests/533-evidence-steps-not-received.sql`;
- priključak baze `server/database/commit-evidence.ts`, HTTP rub `server/http/evidence-commit.ts`;
- ruta `server/contracts/routes/evidence.ts`, vektori `committed-steps-not-received` i `invalid-steps-not-received`.

## Polje `stepsNotReceived`

`evidence.commit.post`, `evidence.commit-four.post` i `evidence.commit-paste.post`, tijelo zahtjeva:

```json
"stepsNotReceived": true
```

- Jedina dopuštena vrijednost je `true`; bez oznake nema ni ključa. Sve ostalo je 422 `invalid`.
- Oznaka je **izjava klijenta** (`stated_by = 'client'`). Ne govori uzrok, broj koraka ni ocjenu studenta i nema slobodnog teksta.
- Izvor teksta se ne uljepšava: svaka promjena u tom segmentu mora imati izvor `unattributed`, inače 422 `invalid`.
- Oznaka je neovisna o razrješenju sukoba (`resolution`); commit smije nositi oboje.
- Sva ostala pravila commita vrijede nepromijenjena: oznaka ne dopušta preskakanje brojeva promjena ni staru bazu.

## Pohrana

- Redak nastaje u istoj transakciji kao prihvaćena revizija i nikad uz odbijen commit. Ako se redak ne može zapisati, commit se poništava.
- Ponovljeni zahtjev šalje istu oznaku i dobiva isti ishod (`duplicate`). Zahtjev s istim `clientTransactionId` i drukčijom oznakom dobiva 409 `txid_reused`.
- Tablica je samo za dodavanje, s prisilnim RLS-om; nijedna izvršna uloga nema pravo na njoj. Uključena je u izvoz ustanove pri izlasku i u noćnu provjeru okidača.
- Strani ključevi na potvrdu i reviziju nemaju kaskadu: brisanje rada po zahtjevu ili isteku roka mora obrisati i oznaku, jer bez toga potvrda i revizija ne mogu nestati.

## Kompatibilnost

- Stari klijent polje ne šalje i radi kao dosad. Stari zapisi nemaju oznaku i ne dobivaju je naknadno.
- Reprodukcija oznaku još ne šalje; to je zaseban korak, jednak za vlasnika i nastavnika.
