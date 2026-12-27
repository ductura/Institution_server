# Vraćanje verzije u reprodukciji v1

**Status: ugovor zadatka SRV-VRACANJE-VERZIJE-DNEVNIK** (`srv-vracanje-verzije-dnevnik`, `Risk: critical`, evidencija). Izvor je nalog orkestratora na Ductus#2074 (c.7670669076): Daniel 13. 12. 2026. (Studio II, prototip t. 3), vraćanje ranije verzije mora se u dnevniku pisanja i reprodukciji bilježiti kao vraćanje (iz koje verzije), ne kao tipkanje ili lijepljenje. Ugovor je aditivan i unatrag kompatibilan: jedno novo neobavezno polje u odgovoru postojeće rute `evidence.replay.post`; nijedno postojeće polje, bajt segmenta, potpis, format evidencije (v4) ni pisanje evidencije se ne mijenja. API 1.350.0.

Kod:

- migracija `db/main/migrations/20261223810000_replay_restores.sql` (samo čitanje: `app.read_replay_restores` i pomoćna `app.replay_restore_marks`);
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

- Ključ je hash segmenta **na ovoj stranici** čija je revizija zabilježena kao vraćanje; segment bez unosa ništa nije vratio.
- `revision`: revizija koju je segment potvrdio (prema `revision` iz potvrde segmenta). `restoredFromRevision`: ranija revizija čiji je tekst vraćen, uvijek manja od `revision`.
- Oznaka se šalje **samo** za segment čija zadnja promjena ima oblik vraćanja: zadnji događaj segmenta ima izvor `unattributed` (kako editor piše vraćanje; `restoreShaped` u `server/evidence/replay.ts`). Zadnja promjena takvog segmenta je vraćanje i klijent je prikazuje kao jedno vraćanje („vraćeno iz verzije N”), ne kao tipkanje ni lijepljenje.
- Poziv `work.restore.post` bez neobaveznog polja `revision` zadržava povijesno pravilo: zapis vraćanja (`app.revision_restore_record`) veže se na **najnižu** kasniju reviziju s istim tekstom. To može biti revizija do koje je dovelo tipkanje (npr. upisana pa obrisana riječ). Segment takve revizije nema oblik vraćanja, pa oznaku ne dobiva: reprodukcija tada vraćanje ne označava, ali nikad ne označava tipkanje kao vraćanje (pregled #1655). Od API-ja 1.356.0 novi klijent navodi točnu potvrđenu reviziju kroz `revision`, kako je opisano niže.
- Šalje se na **svakoj** stranici, kao `resolutions`; vlasnik i nastavnik dobivaju iste bajtove (PRODUCT §5 pravilo 5).
- Polje je neobavezno u ugovoru zbog klijenata starijih verzija; ovaj poslužitelj ga šalje uvijek.

## Pristup i dosljednost

- Iste osobe i isti presjek predaje kao `app.read_replay_source`: student vlasnik i nastavnik zadatka (C-23); svi ostali, neispravan i nepostojeći rad dobivaju prazno, kao za nepostojeći rad. Nastavnikovo čitanje upisuje se u `audit.access_log` kao `replay`, vlasnikovo ne.
- Od migracije `20261229200000` (pgTAP `543`) čitanje uspoređuje glavu zapisa sa zadnjim segmentom, kao `app.read_process_summary_source`; kad se razlikuju, odgovor je bez redaka.
- Oznake se čitaju nakon popisa zapisa i razrješenja (`resolutions`). Oznaka segmenta koji nije na stranici se ne šalje. Neispravan redak (hash, revizija, `restoredFromRevision` ≥ `revision`, dvaput isti segment) daje 503 cijele stranice, nikad stranicu bez oznaka.
- Zapis vraćanja nastaje nakon što je revizija potvrđena (`work.restore.post`), pa se oznaka može pojaviti tek pri kasnijem čitanju iste stranice; jednom zapisana ne nestaje (tablica je samo za dodavanje).
- `app.replay_restore_marks` izvršava samo `ductus_identity` (vlasnik `ductus_evidence`), `app.read_replay_restores` samo `ductus_app` (vlasnik `ductus_identity`); ustanova dolazi iz sesije, nikad iz parametra. Nijedna tablica ni pravo na tablici se ne mijenja.

## Granice i uvjeti

- **Stariji klijenti:** poziv bez `revision` i dalje može ostaviti pravo vraćanje bez oznake kad je ranija revizija slučajno imala isti tekst. Poziv s točnim `revision` uklanja tu neodređenost bez promjene povijesnog ponašanja starih klijenata.
- **Uvjet za WEB:** oznaka postoji samo ako editor vraćanje potvrdi u zasebnom segmentu, odnosno ako je vraćanje zadnja promjena revizije. Ako se vraćanje u istom segmentu spoji s kasnijim tipkanjem, tekst revizije više nije tekst verzije iz koje se vraća, pa zapisa ni oznake nema.
- **Uvjet za WEB:** oznaka postoji samo kad je vlasnik zabilježio vraćanje kroz `work.restore.post`. Klijent nakon provjerene potvrde revizije mora pozvati tu rutu s izvornom i točnom ciljnom revizijom te u reprodukciji prikazati segment iz `restores` kao vraćanje.
- Sažetak procesa (`ductus-process-summary-v1`) se ne mijenja: vraćanje u njemu ni dosad nije bilo lijepljenje. Broj brisanja (`pasteAndDeletionCounts.deletionCount`) i dalje broji vraćanje kao jedan događaj koji uklanja tekst; to nije tipkanje ni lijepljenje, a promjena brojanja je zaseban zadatak ako se traži.
- Lažni dev server nema reviziju po segmentu, pa uvijek šalje `restores: {}`.

## Dovršavanje stvarnog zapisivanja, API 1.356.0

`work.restore.post` sada prima i neobavezni `revision`: `{fromRevision, revision}`. Novi klijent navodi reviziju iz provjerene potvrde upravo spremljenog segmenta. Poslužitelj ne vjeruje tom broju samom po sebi: provjerava vlasnika, ustanovu, isti rad, postojanje kasnije revizije i jednakost cijelog kanonskog hasha izvornog i ciljnog dokumenta. Uz to zahtijeva potpisanu potvrdu upravo tog rada i ciljne revizije; potvrda ranije ili kasnije revizije ili drugog rada nije dovoljna. Potpisani cilj vrijedi i nakon što je rad napredovao na noviju reviziju. Uspjeh mora navesti točno traženu reviziju. Ponovljeni zahtjev za isti par vraća `already_recorded` i nikada ne potroši raniju ili kasniju reviziju jednakog sadržaja.

Poziv bez `revision` zadržava povijesno ponašanje opisano iznad. Time stariji klijenti ostaju kompatibilni, a novi klijent uklanja opisanu neodređenost najniže kasnije revizije. Ciljna potvrda koja još čeka potpis (`pending_signature`), pogrešan hash, nepostojeći cilj ili već drugačije označen cilj daju `no_matching_revision` bez upisa oznake; nevaljani ili nerastući brojevi daju 422. Prava, format segmenta, potpisi i nepromjenjivost povijesti ostaju isti.

Implementacija je u migraciji `20261223880000_restore_exact_revision.sql`, dvama preopterećenjima postojećih funkcija. Klijent mora izdvojiti vraćanje, sačuvati identifikatore i sve ostale kanonske podatke te pričekati provjerenu potvrdu. Za dokument koji je već potpuno jednak nema promjene ni izmišljenog događaja vraćanja.

Regresije su u `db/main/tests/227-revision-restore.sql`, matrici `030-institution-access-matrix.sql`, testovima priključka baze i HTTP rute. Obuhvaćaju odbijanje nepotpisanog cilja bez upisa oznake, potpisane potvrde pogrešne revizije ili rada, uspjeh nakon potpisivanja točnog cilja i nakon novijeg pisanja, ponavljanje istog para, postojeću drugačiju oznaku, pogrešan hash, pristup druge uloge ili ustanove te nevaljane brojeve.

## Vraćanja po sesiji u sažetku procesa, API 1.455.0 (VR-2b)

Plan napada: Ductus#2104. `projection.process-summary-details.post` uz `sessionWords` šalje i `sessionRestores`: po jednu stavku za svaku sesiju iz `summary.sessions.items`, istim redom i s istim rasponom, `{from, to, restored}`. `restored: true` znači da je u toj sesiji vraćena ranija verzija, pa se iz njezinih riječi ne smije izvesti tempo pisanja.

- Vrijede ista pravila kao u reprodukciji: potrebna je zabilježena oznaka **i** oblik vraćanja (`restoreShaped`). Ručno upisan jednak tekst nije vraćanje.
- `null` znači da se oznake nisu mogle pročitati, što nije isto što i „nema vraćanja”; ostatak odgovora se šalje. Polja nema samo kod starijeg poslužitelja.
- Oznake se čitaju pri svakom zahtjevu i ne spremaju se uz broj riječi: vraćanje se bilježi nakon potvrde revizije i ne mijenja zadnji segment zapisa.
- `app.read_process_summary_restores` (migracija `20261227860000`, pgTAP `509`) ima iste čitatelje i isti presjek predaje, a nastavnikovo čitanje bilježi kao `process_summary`, nikad kao `replay`.
- Od migracije `20261229200000` (pgTAP `543`) i ovo čitanje uspoređuje glavu zapisa sa zadnjim segmentom, kao `app.read_process_summary_source`; kad se razlikuju, odgovor je bez redaka.
- Sažetak procesa se ne mijenja, a `deletionCount` i dalje broji vraćanje kao jedan događaj.
- Granica: sažetak i oznake čitaju se u dvije transakcije. Ako predaja ili vraćanje uđe točno između njih, taj jedan odgovor može biti bez nove oznake; sljedeći je točan.
