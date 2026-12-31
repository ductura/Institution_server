# Pomak sata uređaja v1

**Status: ugovor zadatka R-169** (`Risk: critical`, evidencija). Uz događaj u reprodukciji stoje dva vremena: minuta na satu uređaja i minuta primitka na poslužitelju. Prva je u segmentu zapisana u UTC-u, pa se bez pomaka ne zna što je sat uređaja pokazivao. Ovaj ugovor dodaje samo taj pomak. Aditivan je: jedno neobavezno polje u zahtjevu i jedno u odgovoru (API 1.538.0). Nijedan bajt segmenta, potvrda, potpis ni format evidencije se ne mijenja.

Kod:

- migracija `db/main/migrations/20261231130000_device_utc_offset.sql` (tablica `evidence.device_utc_offset`, `app.commit_evidence_segment` s 13 argumenata, `app.read_replay_device_offsets`);
- pgTAP `db/main/tests/563-evidence-device-utc-offset.sql`, `db/main/tests/564-replay-device-offsets.sql` i redci u `030-institution-access-matrix.sql`;
- upis: `server/http/evidence-commit.ts`, `server/evidence/service.ts`, `server/database/commit-evidence.ts`; vektori `committed-device-utc-offset` i `invalid-device-utc-offset`;
- čitanje: `server/database/replay-device-offsets/`, `server/evidence/replay.ts` (`readReplayPage`), `server/http/evidence-replay.ts`; vektor `first-page-device-utc-offset`.

## Polje `deviceUtcOffsetMinutes`

`evidence.commit.post`, `evidence.commit-four.post` i `evidence.commit-paste.post`, tijelo zahtjeva:

```json
"deviceUtcOffsetMinutes": 120
```

- Pomak od UTC-a u minutama, prema istoku pozitivan: cijeli broj od −720 do 840, djeljiv s 15. Sve ostalo je 422 `invalid`. Klijent koji pomak ne zna ključ ne šalje.
- Šalje se samo pomak, nikad naziv vremenske zone ni mjesta.
- Pomak je **izjava klijenta** (`stated_by = 'client'`) o satu u trenutku zatvaranja segmenta. Poslužitelj ga ne provjerava i ne zaključuje iz njega ništa o studentu.
- Neovisan je o poljima `resolution` i `stepsNotReceived`; commit smije nositi sva tri.

## Redoslijed

Redoslijed zapisa određuju lanac hasheva i redni broj događaja (`sequenceFrom`, `sequenceTo`). Ni sat uređaja ni njegov pomak ne sudjeluju u redoslijedu, u granici predaje ni u provjeri roka.

## Pohrana

- Redak nastaje u istoj transakciji kao prihvaćena revizija i nikad uz odbijen commit.
- Ponovljeni zahtjev šalje isti pomak (ili ga ne šalje, ako ga nije bilo) i dobiva isti ishod (`duplicate`); drukčiji pomak uz isti `clientTransactionId` je 409 `txid_reused`. Klijent zato pomak sprema uz zatvoreni commit i ne računa ga ponovno.
- Tablica je samo za dodavanje, s prisilnim RLS-om; nijedna izvršna uloga nema pravo na njoj. Uključena je u izvoz ustanove pri izlasku. Strani ključevi nemaju kaskadu, kao ni u tablici `evidence.steps_not_received`.

## Pomak u reprodukciji

`POST /api/v1/evidence/replay` (`evidence.replay.post`), odgovor 200, neobavezno polje:

```json
"deviceOffsets": {
  "<sha256 segmenta>": { "statedBy": "client", "utcOffsetMinutes": 120 }
}
```

- Ključ je hash segmenta **na toj stranici** čiji je commit nosio pomak. Kad ga nema nijedan segment stranice, nema ni polja.
- Vlasnik rada i nastavnik koji već ima pravo na reprodukciju dobivaju iste bajtove, uz isti presjek predaje kao `app.read_replay_source`. Svi ostali dobivaju odgovor kao za nepostojeći rad. Nastavnikovo čitanje upisuje se u `audit.access_log` kao `replay`, vlasnikovo ne.
- Pomaci se čitaju prije sesija pisanja, koje potvrđuju presjek cijele stranice. Ako se ne mogu pročitati, cijela stranica je 503 `context`, nikad stranica bez njih.
- `evidence.replay-authors.post`, sažetak procesa i potvrde ovo polje nemaju.

## Kompatibilnost

- Stari klijent polje ne šalje i radi kao dosad. Stari zapisi nemaju pomak i ne dobivaju ga naknadno; prikaz tada kaže da zona nije zabilježena.
- Poslužitelj prije ove inačice polje odbija kao nepoznato (422 `invalid`), pa klijent šalje pomak tek poslužitelju s ovim ugovorom.
