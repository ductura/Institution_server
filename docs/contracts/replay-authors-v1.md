# Reprodukcija s autorima v1

**Status: ugovor zadatka IP-13, prvi dio** (`Risk: critical`, evidencija). Izvor je plan Ductus#2109, odjeljci 1–3. Ugovor je nova ruta: postojeća `evidence.replay.post` ostaje bajt u bajt ista, i za samostalni i za zajednički rad. Od API 1.516.0.

Kod:

- migracija `db/main/migrations/*_replay_authors.sql` (samo čitanje: `app.read_replay_authors` i pomoćna `app.replay_segment_authors`);
- pgTAP `db/main/tests/508-replay-authors.sql` i redci u `030-institution-access-matrix.sql`;
- priključak baze `server/database/replay-authors.ts` (`createReplayAuthorReader`, `authorsResult`), popis čitanja rada `server/database/access-log/work-read-paths.ts`;
- izvođenje osoba i sesija `server/evidence/replay-authors.ts` (`attributeRecord`, `readReplayAuthorsPage`), HTTP rub u `server/http/`;
- ruta `server/contracts/routes/evidence.ts` (`replayAuthors`), vektori `server/contracts/vectors/evidence.replay-authors.post.json`;
- testovi kroz pravi poslužitelj i bazu `tests/db/evidence-replay-authors-route.integration.test.ts`.

## Odgovor

`POST /api/v1/evidence/replay-authors` (`evidence.replay-authors.post`). Zahtjev, zaštite, straničenje i `head` jednaki su kao u `evidence.replay.post`. Za imena u zajedničkom radu dodatno vrijedi provjera D-342. Odgovor 200 nosi ista polja stranice i još:

```json
"replayFormat": "ductura.replay-authors.v1",
"notice": "not_authorship_evidence",
"persons": [
  { "person": "1f0c5b7a9d2e4c68", "givenName": "Ana", "familyName": "Izmišljena" },
  { "person": "8a3d6e1b0c9f7254", "givenName": "Borna", "familyName": "Izmišljeni" }
],
"authors": [
  { "person": "1f0c5b7a9d2e4c68", "session": 1 },
  { "person": "8a3d6e1b0c9f7254", "session": 2 }
],
"sessions": [
  { "number": 1, "person": "1f0c5b7a9d2e4c68", "firstIndex": 0, "lastIndex": 8, "startedAt": "2026-10-14T09:00:00.000Z", "endedAt": "2026-10-14T09:41:00.000Z" },
  { "number": 2, "person": "8a3d6e1b0c9f7254", "firstIndex": 1, "lastIndex": 9, "startedAt": "2026-10-14T09:02:00.000Z", "endedAt": "2026-10-14T09:44:00.000Z" }
]
```

- `authors`: jedan zapis po segmentu stranice, redom polja `segments`: osoba i `number` njezine sesije.
- Autor je osoba čija je sesija poslala segment, kako ju je poslužitelj zapisao pri prihvaćanju. Tvrdnja uređaja se ne koristi. Segment nastao prije tima poslao je vlasnik zapisa. Bivši član ostaje autor svojih segmenata.
- Segment napisan bez veze ima autora koji ga je poslao, a oznaka u bajtovima segmenta ostaje. Kad student prihvati prijedlog ili izravnu izmjenu nastavnika, autor segmenta je pošiljatelj; izvor izmjene i dalje nosi `suggestions`.
- `persons`: svi koji su poslali barem jedan segment do `head`, isti popis na svakoj stranici, abecedno (prezime, ime). Osoba čiji račun nema spremljeno ime ostaje na popisu: `givenName` i `familyName` su oba `null`, a stoji iza imenovanih. Zaslon tada ispisuje neutralan tekst, nikad izmišljeno ime. Redoslijed ne ovisi o količini ni vremenu rada.
- `person`: oznaka osobe unutar ovog zapisa. Razlikuje dvije osobe istog imena i dvije osobe bez imena, a izvan zapisa ne znači ništa: ista osoba u drugom radu ima drugu oznaku. Osoba koja je promijenila ime ostaje jedna osoba, s današnjim imenom.
- `sessions`: segmenti koje je jedna osoba poslala u jednom otvaranju rada. Naizmjenično pisanje dvoje ljudi ne otvara novu sesiju, pa se sesije mogu preklapati: `firstIndex` i `lastIndex` su prvi i zadnji segment sesije, ali segmenti između njih mogu pripadati drugoj sesiji. Točna pripadnost je u `authors`. Dva uređaja iste osobe su dvije sesije.
- `startedAt` i `endedAt` su cijela UTC minuta u kojoj je **poslužitelj** prihvatio prvi, odnosno zadnji segment sesije. Popis sesija šalje se samo na prvoj stranici (`from: 0`); kasnije stranice imaju `sessions: []`.
- `sessionId` klijenta ne izlazi kroz nova polja (ostaje samo u bajtovima segmenta).
- `notice`: tko je poslao segment nije dokaz tko je smislio tekst.

## Pristup i dosljednost

- Pravo na reprodukciju i presjek predaje provjeravaju se kao i za uobičajenu reprodukciju. Svi koji imaju pravo na oznake dobivaju jednak sadržaj.
- Za zajednički rad vrijedi D-342. Zadatak mora nositi predložak 4 od stvaranja. Svaki pošiljatelj u presjeku mora imati potvrdu s valjanim otiskom predloška 4 najkasnije u trenutku svojeg prvog primitka, čak i ako je kasnije napustio tim. Ranije potvrđene inačice zadatka vrijede za tada poslane promjene. Student koji čita mora potvrditi i sadašnju inačicu. Poslužitelj uspoređuje vrijeme primitka bez zaokruživanja, a odgovor i dalje daje samo minute.
- `app.replay_author_notice` ovlaštenom čitatelju zajedničkog rada vraća samo 4, inače NULL. Ne daje tuđe potvrde, vremena ni broj članova. `app.read_replay_authors` za svaku stranicu neovisno provjerava iste uvjete na istom presjeku koji će vratiti. Bez potvrde nema oznaka i ruta za zapis sa segmentima vraća isto što i za nepostojeći rad (404). Na nultoj reviziji odgovor nema osoba, oznaka ni sesija. Uobičajena reprodukcija i samostalni rad ostaju nepromijenjeni.
- Dok zadatak skriva imena, nastavniku je i ova ruta 404, kao i postojeća. Ruta tada ne daje ni zamjenske oznake. Nakon otkrivanja imena radi uobičajeno.
- Čitanje se upisuje u `audit.access_log` kao `replay`, po istom pravilu kao postojeća reprodukcija; jedno čitanje ne stvara dvije različite vrste zapisa.
- Ako autor bilo kojeg segmenta do `head` nedostaje ili je neispravan, cijeli odgovor je 503. Isto vrijedi za pola imena i za prazno ime. Nema pogađanja ni djelomične stranice. Nositelj zapisa vrijedi kao autor samo za segmente prije prvog zajedničkog, a prvi zajednički je najraniji koji ima zapisanog autora (isto pravilo kao kod dohvata promjena zajedničkog rada). Ako nedostaje zapis pošiljatelja, odsječak primljen u trenutku povezivanja rada s timom ili poslije njega ne može se pripisati nositelju. Vrijeme može samo isključiti pripisivanje. Račun bez spremljenog imena nije takav slučaj: autor je poznat, samo bez imena.
- Zapis koji više ne drži `head` daje 409 `record_changed`, kao postojeća reprodukcija.
- Vrijedi ista granica usporednog čitanja segmenata kao u postojećoj reprodukciji.
- `app.replay_segment_authors` izvršava samo `ductus_identity`, `app.read_replay_authors` samo `ductus_app`; ustanova dolazi iz sesije, nikad iz parametra. Nijedna tablica ni pravo na tablici se ne mijenja.

## Granice (D-239)

- Odgovor nema zbroja, postotka, trajanja ni poretka po osobi. Prikaz ih ne smije izvoditi iz popisa segmenata, sesija ni vremena (PRODUCT §5 pravilo 4).
- Vrijeme prihvaćanja je vrijeme kad je segment stigao na poslužitelj, ne kad je napisan.
