# Oznaka da raniji koraci nisu primljeni v1

**Status: ugovor zadatka OPORAVAK-SLANJA** (`Risk: critical`, evidencija). Kad student nastavi rad svojim tekstom nakon koraka koje njegov uređaj nije uspio predati, prekid ostaje vidljiv u zapisu. Ugovor je aditivan: jedno neobavezno polje u zahtjevu postojećih ruta (API 1.502.0) jedno u odgovoru reprodukcije (API 1.505.0) i jedno u sažetku procesa (API 1.509.0). Nijedan bajt segmenta, potvrda, potpis ni format evidencije se ne mijenja.

Kod:

- migracija `db/main/migrations/20261229130000_evidence_steps_not_received.sql` (tablica `evidence.steps_not_received`, `app.commit_evidence_segment` s 12 argumenata);
- pgTAP `db/main/tests/533-evidence-steps-not-received.sql`;
- priključak baze `server/database/commit-evidence.ts`, HTTP rub `server/http/evidence-commit.ts`;
- ruta `server/contracts/routes/evidence.ts`, vektori `committed-steps-not-received`, `invalid-steps-not-received`, `committed-interruption` i `invalid-interruption`;
- čitanje za reprodukciju: migracija `db/main/migrations/20261229160000_replay_steps_not_received.sql` (`app.read_replay_steps_not_received` i pomoćna `app.replay_steps_not_received_marks`), pgTAP `db/main/tests/535-replay-steps-not-received.sql` i redci u `030-institution-access-matrix.sql`, priključak baze `server/database/replay-steps-not-received/`, stranica `server/evidence/replay.ts` (`readReplayPage`), HTTP rub `server/http/evidence-replay.ts`, vektor `first-page-steps-not-received`.

## Polje `stepsNotReceived`

`evidence.commit.post`, `evidence.commit-four.post` i `evidence.commit-paste.post`, tijelo zahtjeva:

```json
"stepsNotReceived": true
```

- Jedina dopuštena vrijednost je `true`; bez oznake nema ni ključa. Sve ostalo je 422 `invalid`.
- Oznaka je **izjava klijenta** (`stated_by = 'client'`). Ne govori broj koraka ni ocjenu studenta i nema slobodnog teksta; uzrok prekida klijent smije navesti samo poljem `interruption`.
- Izvor teksta se ne uljepšava: svaka promjena u tom segmentu mora imati izvor `unattributed`, inače 422 `invalid`.
- Oznaka je neovisna o razrješenju sukoba (`resolution`); commit smije nositi oboje.
- Sva ostala pravila commita vrijede nepromijenjena: oznaka ne dopušta preskakanje brojeva promjena ni staru bazu.

## Uzrok prekida (`interruption`, R-143)

Uz oznaku klijent smije navesti što je prekinulo zapis prije tog commita:

```json
"stepsNotReceived": true,
"interruption": { "cause": "offline", "statedBy": "client" }
```

- `cause` je `offline` (nije bilo veze) ili `unclean_close` (stranica nije uredno zatvorena). Druge vrijednosti, drugi ključevi i `interruption` bez oznake su 422 `invalid`.
- To je **izjava preglednika, ne dokaz**. Poslužitelj je ne provjerava, ne nagađa i ne ocjenjuje; bez polja uzrok ostaje nepoznat. Ništa ne govori o uređaju.
- Ponovljeni zahtjev šalje isti uzrok, ili nijedan ako ga prvi nije imao; inače 409 `txid_reused`.
- Isti oblik vraća se u reprodukciji (`stepsNotReceived.<hash>.interruption`) i u stavci sažetka procesa (`stepsNotReceived.items[].interruption`). Kad ga klijent nije naveo, nema ni ključa, i odgovor ima iste bajtove kao prije.
- Pohrana: stupac `evidence.steps_not_received.interruption_cause` (NULL je nepoznato) i `app.commit_evidence_segment` s 13 argumenata. Funkcija s 12 argumenata ostaje i ne navodi uzrok. Migracije `db/main/migrations/*_evidence_interruption_cause.sql` i `*_evidence_interruption_cause_validate.sql`, pgTAP `533`, `535` i `541`.
- Potvrda, segment, lanac i potpis ne nose uzrok i ne mijenjaju se.
- Uzrok u bazi koji poslužitelj ne poznaje čini oznake neispravnima: 503, nikad odgovor bez uzroka.

## Pohrana

- Redak nastaje u istoj transakciji kao prihvaćena revizija i nikad uz odbijen commit. Ako se redak ne može zapisati, commit se poništava.
- Ponovljeni zahtjev šalje istu oznaku i dobiva isti ishod (`duplicate`). Zahtjev s istim `clientTransactionId` i drukčijom oznakom dobiva 409 `txid_reused`.
- Tablica je samo za dodavanje, s prisilnim RLS-om; nijedna izvršna uloga nema pravo na njoj. Uključena je u izvoz ustanove pri izlasku i u noćnu provjeru okidača.
- Strani ključevi na potvrdu i reviziju nemaju kaskadu: brisanje rada po zahtjevu ili isteku roka mora obrisati i oznaku, jer bez toga potvrda i revizija ne mogu nestati.

## Oznaka u reprodukciji

`POST /api/v1/evidence/replay` (`evidence.replay.post`), odgovor 200, neobavezno polje od API-ja 1.505.0:

```json
"stepsNotReceived": {
  "<sha256 segmenta>": { "statedBy": "client" }
}
```

- Ključ je hash segmenta **na toj stranici** čiji je commit nosio oznaku. Oznaka segmenta s druge stranice ne šalje se.
- Kad nijedan segment stranice nema oznaku, nema ni polja.
- `statedBy` je uvijek `client`: to je izjava klijenta, bez broja koraka i bilo čega o studentu. Uz nju stoji `interruption` samo kad ga je klijent naveo (odjeljak „Uzrok prekida”).
- Vlasnik rada i nastavnik koji već ima pravo na reprodukciju dobivaju iste bajtove, uz isti presjek predaje kao `app.read_replay_source`. Svi ostali dobivaju odgovor kao za nepostojeći rad. Nastavnikovo čitanje upisuje se u `audit.access_log` kao `replay`, vlasnikovo ne.
- Oznake se čitaju prije sesija pisanja, koje se čitaju zadnje i potvrđuju presjek cijele stranice; zapis promijenjen tijekom čitanja završava kao promijenjen zapis. Ako se ne mogu pročitati ili je redak neispravan, cijela stranica je 503 `context`, nikad stranica bez oznaka.
- Ruta nema novih parametara, a istu oznaku u sažetku procesa opisuje odjeljak „Oznaka u sažetku procesa”.

## Čitanje za sažetak procesa

`app.read_process_summary_steps_not_received(rad, površina)` (migracija `20261229180000`, pgTAP `541`) daje iste retke kao čitanje za reprodukciju, istim čitateljima i uz isti presjek predaje.

- Površina je `process_summary` ili `fast_path`; svaka druga je ZD422. Nastavnikovo čitanje upisuje se u `audit.access_log` kao ta površina, nikad kao `replay`, a unutar istog otvaranja ostaje jedan redak. Vlasnikovo i odbijeno čitanje ne upisuju se.
- Tuđi rad, rad bez uvida i nepostojeći rad daju isti odgovor: bez redaka.
- Priključak baze je `createSummaryStepsNotReceivedReader` u `server/database/replay-steps-not-received/`.
- Od migracije `20261229190000` ovo čitanje i čitanje za reprodukciju uspoređuju glavu zapisa sa zadnjim segmentom, kao `app.read_process_summary_source`; kad se razlikuju, odgovor je bez redaka.

## Oznaka u sažetku procesa

Od API-ja 1.509.0 sažetak `ductus-process-summary-v1` ima neobavezno polje:

```json
"stepsNotReceived": {
  "evidenceKind": "declared",
  "items": [{ "previousEndedAt": "<UTC>", "nextStartedAt": "<UTC>" }]
}
```

- Isto je u sva tri odgovora 200: `projection.process-summary.post` (vrh tijela), `projection.process-summary-details.post` (`summary`) i `teacher.fast-path.post` (`students[].record.summary`).
- Jedna stavka za svaki segment s oznakom, redom zapisa. `previousEndedAt` je kraj prethodnog primljenog segmenta, a kad je označen prvi segment, tog ključa nema. `nextStartedAt` je početak označenog segmenta.
- Kad oznake nema, nema ni polja, i sažetak ima iste bajtove kao dosad. Prazan `items` se ne šalje.
- `evidenceKind` je uvijek `declared`: izjava klijenta, bez broja koraka i bilo čega o studentu. Stavka ima `interruption` samo kad ga je klijent naveo (odjeljak „Uzrok prekida”). `gaps` (opaženi razmaci) se ne mijenja.
- Uz oznaku je `recordState` uvijek `has_gaps`.
- Vlasnik i nastavnik s uvidom dobivaju iste bajtove. Oznake se čitaju tek kad je zapis pronađen; ako se ne mogu pročitati, odgovor je 503, nikad sažetak bez njih, a nedostupan sažetak ne nosi oznake.
- `activeEditingMinutes` se ne mijenja: vrijeme koje nije primljeno ne procjenjuje se.

## Potvrda predaje

Potvrda `ductus-submission-receipt-v2` ima polje `evidenceRecord` s vrijednostima `continuous` i `with_gaps`. Nema novih polja ni nove inačice.

- Vrijednost određuje baza kad priprema potvrdu (`app.prepare_submission_receipt`, migracija `20261229190000`, pgTAP `542`): `with_gaps` kad oznaku ima bar jedan segment do predane revizije, inače `continuous`. Oznaka nakon predane revizije ne ulazi u potvrdu. Ostala polja i njihov zapis su isti.
- Poslužitelj prima obje, potpisuje pripremljeni tekst i svaku drugu vrijednost odbija bez potvrde.
- Rad kojemu je potvrda izdana prije te migracije zadržava vrijednost iz potvrde, i kad njegov zapis ima oznaku. Sažetak i reprodukcija oznaku tada i dalje pokazuju.
- Izdana potvrda se ne mijenja. Ponovljena predaja vraća istu potvrdu s vrijednošću koju ona nosi, bez novog potpisa.
- Sva ostala polja i dalje moraju odgovarati rekonstrukciji i spremljenoj predaji.

## Kompatibilnost

- Stari klijent polje ne šalje i radi kao dosad. Stari zapisi nemaju oznaku i ne dobivaju je naknadno.
- Klijent koji polje `stepsNotReceived` u reprodukciji ne poznaje dobiva sve ostalo kao dosad.
- Polje `interruption` u odgovoru dobiva samo zapis čiji ga je klijent poslao. Web odgovore provjerava zatvorenom shemom, pa prvo mora prihvaćati polje, a tek onda ga slati.
