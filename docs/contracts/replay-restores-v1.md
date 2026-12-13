# Vraćanje verzije u reprodukciji v1

**Status: ugovor zadatka SRV-VRACANJE-VERZIJE-DNEVNIK** (`srv-vracanje-verzije-dnevnik`, `Risk: critical`, evidencija). Izvor je nalog orkestratora na Ductus#2074 (c.7670669076): Daniel 13. 12. 2026. (Studio II, prototip t. 3), vraćanje ranije verzije mora se u dnevniku pisanja i reprodukciji bilježiti kao vraćanje (iz koje verzije), ne kao tipkanje ili lijepljenje. Ugovor je aditivan i unatrag kompatibilan: jedno novo neobavezno polje u odgovoru postojeće rute `evidence.replay.post`; nijedno postojeće polje, bajt segmenta, potpis, format evidencije (v4) ni pisanje evidencije se ne mijenja. API 1.345.0.

Kod:

- migracija `db/main/migrations/20261223720000_replay_restores.sql` (samo čitanje: `app.read_replay_restores` i pomoćna `app.replay_restore_marks`);
- pgTAP `db/main/tests/365-replay-restores.sql` i redci u `030-institution-access-matrix.sql`;
- priključak baze `server/database/replay-restores/` (`createReplayRestoreReader`, `restoresResult`);
- stranica reprodukcije `server/evidence/replay.ts` (`readReplayPage`), HTTP rub `server/http/evidence-replay.ts`;
- ruta `server/contracts/routes/evidence.ts`, vektori `server/contracts/vectors/evidence.replay.post.json`;
- lažni dev server `packages/test-fakes/dev-server/evidence-routes.ts` (uvijek `restores: {}`);
- regresijski test `server/evidence/replay-restore.test.ts`.

## Postojeće ponašanje (provjereno prije izmjene)

- Editor (WEB `restore-editor.ts`, PIL-D7-OBNOVA) vraćanje upisuje kao **jednu** promjenu cijelog lista (`setContent` uz `appChange`), pa zapis dobiva jedan događaj s izvorom `unattributed` (ORIG-VRSTA-WEB), nikad `paste` ni `editor`. Poslužitelj u sažetku procesa kao lijepljenje broji samo `paste` (`PASTE_SOURCES`), pa vraćanje nikad nije bilo lijepljenje ni niz koraka tipkanja.
- Format evidencije nema mjesto za „vraćeno iz verzije N”. Taj podatak poslužitelj već drži u `evidence.revision_restore` (INT-21 C, `work.restore.post`, migracija `20261214100000`), ali ga je dosad pokazivao samo u popisu verzija (`work.versions.get`, `restoredFromRevision`). Reprodukcija ga nije imala, pa se vraćanje u njoj vidjelo samo kao zamjena teksta bez izvora.

## Polje `restores`

`POST /api/v1/evidence/replay` (`evidence.replay.post`), odgovor 200, novo neobavezno polje:

```json
"restores": {
  "<sha256 segmenta>": { "kind": "restore", "revision": 3, "restoredFromRevision": 1 }
}
```

- Ključ je hash segmenta **na ovoj stranici** čija je revizija zabilježena kao vraćanje **i** čija je zadnja promjena oblika vraćanja iz editora: jedan događaj s izvorom `unattributed` koji ostavlja završni dokument segmenta (`restoreShaped` u `server/evidence/replay.ts`). Segment bez unosa ništa nije vratio.
- `revision`: revizija koju je segment potvrdio (prema `revision` iz potvrde segmenta). `restoredFromRevision`: ranija revizija čiji je tekst vraćen, uvijek manja od `revision`.
- Zadnja promjena tog segmenta je vraćanje i klijent je prikazuje kao jedno vraćanje („vraćeno iz verzije N”), ne kao tipkanje ni lijepljenje.
- **Tipkanje se nikad ne označava kao vraćanje.** `work.restore.post` reviziju bira samo po tekstu (najniža kasnija revizija istog studenta s hashom verzije iz koje se vraća, migracija `20261214100000`). Tipkanje koje tekst slučajno vrati na tu verziju (upisana pa obrisana riječ) ima isti hash, pa zapis može pasti na tu reviziju. Zato poslužitelj oznaku šalje samo za segment čija je zadnja promjena oblika vraćanja; segment čija je zadnja promjena tipkanje (`editor`, `composition`, `keyless-input`), lijepljenje, izrezivanje, ispuštanje ili drugi izvor nikad nije označen, što god zapis kaže (presuda pregleda c.7672266260, t. 1).
- Šalje se na **svakoj** stranici, kao `resolutions`; vlasnik i nastavnik dobivaju iste bajtove (PRODUCT §5 pravilo 5).
- Polje je neobavezno u ugovoru zbog klijenata starijih verzija; ovaj poslužitelj ga šalje uvijek.

## Pristup i dosljednost

- Iste osobe i isti presjek predaje kao `app.read_replay_source`: student vlasnik i nastavnik zadatka (C-23); svi ostali, neispravan i nepostojeći rad dobivaju prazno, kao za nepostojeći rad. Nastavnikovo čitanje upisuje se u `audit.access_log` kao `replay`, vlasnikovo ne.
- Oznake se čitaju nakon popisa zapisa i razrješenja (`resolutions`). Oznaka segmenta koji nije na stranici se ne šalje. Neispravan redak (hash, revizija, `restoredFromRevision` ≥ `revision`, dvaput isti segment) daje 503 cijele stranice, nikad stranicu bez oznaka.
- Zapis vraćanja nastaje nakon što je revizija potvrđena (`work.restore.post`), pa se oznaka može pojaviti tek pri kasnijem čitanju iste stranice; jednom zapisana ne nestaje (tablica je samo za dodavanje).
- `app.replay_restore_marks` izvršava samo `ductus_identity` (vlasnik `ductus_evidence`), `app.read_replay_restores` samo `ductus_app` (vlasnik `ductus_identity`); ustanova dolazi iz sesije, nikad iz parametra. Nijedna tablica ni pravo na tablici se ne mijenja.

## Granice i otvoreno

- **Otvoreno za WEB:** oznaka postoji samo kad je vlasnik zabilježio vraćanje kroz `work.restore.post`. WEB stranica vraćanja (`RestoreHost.tsx`) to danas ne zove („Client-only: the evidence contract has no place for them yet”), pa je prije WEB zadatka `restores` uvijek prazan. WEB treba nakon potvrde revizije pozvati `work.restore.post` i u reprodukciji prikazati segment iz `restores` kao vraćanje. Uvjeti za WEB:
  - Vraćanje se potvrđuje **u zasebnom segmentu**, kao njegova zadnja promjena: ako se spoji s kasnijim tipkanjem u istom segmentu, hash revizije više nije jednak verziji iz koje se vraća (zapis daje `no_matching_revision`), a zadnja promjena nije vraćanje, pa oznake nema.
  - `work.restore.post` se zove odmah nakon potvrde te revizije, a vraćanje se potvrđuje u sučelju samo ako je vraćena revizija ona koju je klijent spremio (ugovor `work.restore.post`).
- **Poznata granica zapisa (izvan ovog zadatka):** ako je ranija revizija s istim tekstom nastala tipkanjem, `work.restore.post` zapis veže na nju (najniža kandidatska), pa pravo vraćanje u reprodukciji ostaje bez oznake (nikad obrnuto: tipkanje se ne označava). Promjena izbora revizije u `app.revision_restore_record` mijenja ugovor `work.restore.post` („the lowest later revision”) i popis verzija, pa je zaseban zadatak.
- Potpisani sažetak procesa (`ductus-process-summary-v1`) se ne mijenja: vraćanje u njemu ni dosad nije bilo lijepljenje. Broj brisanja (`pasteAndDeletionCounts.deletionCount`) i dalje broji vraćanje kao jedan događaj koji uklanja tekst; to nije tipkanje ni lijepljenje, a promjena brojanja je zaseban zadatak ako se traži.
- Lažni dev server nema reviziju po segmentu, pa uvijek šalje `restores: {}`.
