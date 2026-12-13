# Prihvaćen prijedlog mentora u dnevniku pisanja v1

**Status: ugovor zadatka SRV-PRIJEDLOG-DNEVNIK** (`srv-prijedlog-dnevnik`, `Risk: critical`, evidencija). Izvor je nalog orkestratora na Ductus#2074 (c.7670668032): Daniel 13. 12. 2026. (Ductura Studio II, prototip t. 1, „dodaj sve 3”). Nadogradnja prijedloga nastavnika (SRV-ED42-PRIJEDLOZI, `collaboration.suggestion`) i zapisa primjene (NAS-PROTO-PODRIJETLO-SRV, `collaboration.suggestion_application`). Ugovor je aditivan i unatrag kompatibilan: jedno novo neobavezno polje u odgovoru postojeće rute `evidence.replay.post`; nijedno postojeće polje, bajt segmenta, potpis, format segmenta ni pisanje evidencije se ne mijenja. API 1.345.0.

Kod:

- migracija `db/main/migrations/20261223750000_suggestion_writing_log.sql` (samo čitanje: `app.read_replay_suggestions` i pomoćna `app.replay_segment_revisions`);
- pgTAP `db/main/tests/365-replay-suggestions.sql` i redci u `030-institution-access-matrix.sql`;
- priključak baze `server/database/replay-source.ts` (`createReplaySuggestionReader`, `suggestionsResult`), popis čitanja rada `server/database/access-log/work-read-paths.ts`;
- stranica reprodukcije `server/evidence/replay.ts` (`readReplayPage`), HTTP rub `server/http/evidence-replay.ts`;
- ruta `server/contracts/routes/evidence.ts`, vektori `server/contracts/vectors/evidence.replay.post.json`;
- lažni dev server `packages/test-fakes/dev-server/evidence-routes.ts` (ne veže prijedloge, pa uvijek šalje `{}`);
- regresija i vezivanje na pravom PostgreSQL-u: `server/database/suggestions/suggestions.pg.integration.test.ts`.

## Polje `suggestions`

`POST /api/v1/evidence/replay` (`evidence.replay.post`), odgovor 200, novo neobavezno polje, na svakoj stranici:

```json
"suggestions": {
  "<segmentHash>": {
    "kind": "accepted_suggestion",
    "suggestionId": "0e4a5b6c-7d8e-4f90-8a1b-2c3d4e5f6a7b",
    "authorRole": "teacher",
    "anchor": { "nodeId": "…", "quote": "tri trga", "prefix": "ima ", "suffix": ".", "startHint": 20, "endHint": 28 },
    "beforeRevision": 1
  }
}
```

- Ključ je hash segmenta **na toj stranici** čija je revizija točno prihvaćeni prijedlog: zapis primjene iz prihvaćanja (hash stanja prije i točnih bajtova poslije) vezan je studentovim vlastitim spremanjem evidencije (`bind_suggestion_application`) uz v4 reviziju čiji su kanonski hashevi prije i poslije točno ti. Čitanje te hasheve ponovno uspoređuje s `evidence.document_revision`.
- `kind`: zatvoren popis, zasad samo `accepted_suggestion` („prihvaćen prijedlog mentora”).
- `suggestionId`: ID prijedloga iz `collaboration.suggestions-list.post`.
- `authorRole`: uloga autora u odnosu prema radu, nikad identitet. Prijedlog može napisati samo nastavnik rada (`create_suggestion`), pa je vrijednost `teacher`.
- `anchor`: sidro na kojem je prijedlog napravljen (šest polja, kao u popisu prijedloga).
- `beforeRevision`: verzija „prije prijedloga”, revizija neposredno prije one koja nosi prijedlog. Njezin tekst je kontrolna točka te revizije: u reprodukciji je to `initialDocumentHash` segmenta, a u popisu verzija (`work.versions.get`) stavka `checkpoint` s tom revizijom.
- Segment bez unosa ne nosi prihvaćen prijedlog. Unosi segmenata izvan stranice se ne šalju.
- Polje je neobavezno u ugovoru zbog klijenata starijih verzija; ovaj poslužitelj ga šalje uvijek (prazno `{}` kad nema događaja).

## Pristup i dosljednost

- Iste osobe i isti presjek predaje kao `app.read_replay_source` i `app.read_replay_sessions`: student vlasnik i nastavnik zadatka (C-23); svi ostali dobivaju isto što i za nepostojeći rad (bez redaka, ruta 404 već na izvoru). Vlasnik i nastavnik dobivaju iste bajtove (PRODUCT §5 pravilo 5). Nastavnikovo čitanje upisuje se u `audit.access_log` kao `replay`, vlasnikovo ne.
- Događaji se čitaju nakon popisa zapisa, kao razrješenja (`resolutions`); čitač koji ne uspije ruši cijelu stranicu (503), nikad stranicu bez događaja. Neispravan redak (hash, ID, uloga, sidro, revizija) daje 503.
- `app.replay_segment_revisions` izvršava samo `ductus_identity` (vlasnik `ductus_evidence`), `app.read_replay_suggestions` samo `ductus_app` (vlasnik `ductus_identity`); ustanova dolazi iz sesije, nikad iz parametra. Nijedna tablica ni pravo na tablici se ne mijenja.

## Granice

- Tekst rada i dalje mijenja samo student: prihvaćanje vraća točne bajtove za njegov `live.document.put`, a lanac piše njegov klijent. Nastavnik nikad ne piše dokument ni hash lanac; ovaj ugovor ništa ne piše.
- Zastario prijedlog (citat se promijenio) i dalje je 409 pri prihvaćanju, kao prije; ne ostavlja zapis primjene ni događaj, a dokument, stanje uživo i lanac ostaju nepromijenjeni.
- Bez zaključivanja o autorstvu: događaj kaže samo što je student prihvatio i gdje. Ne računa se udio, postotak ni oznaka osobe.
- Format segmenta se ne mijenja: rezervirani izvor `applied-suggestion` (D-34) ostaje odbijen u v2, v3 i v4. Događaj stoji uz lanac (vezan hashevima revizije), ne u bajtovima segmenta.

## Otvoreno

- Prihvaćen prijedlog koji student objavi zajedno s vlastitim izmjenama u istom segmentu još se ne veže uz reviziju (nastavak #1383, NAS-PROTO-PODRIJETLO-SRV), pa za njega dnevnik zasad nema događaja. Prijedlog je i dalje „prihvaćen” u popisu prijedloga.
- Uloga autora razlikuje samo `teacher`. Razlikovanje mentora rada od nastavnika kolegija traži zapis uloge pri stvaranju prijedloga (nova migracija na `collaboration.suggestion`) i proširenje zatvorenog popisa, što je prijelomna promjena odgovora; ide zasebnim zadatkom uz odluku.
