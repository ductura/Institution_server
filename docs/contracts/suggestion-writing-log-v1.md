# Prihvaćen prijedlog mentora u dnevniku pisanja v1

**Status: ugovor zadatka SRV-PRIJEDLOG-DNEVNIK** (`srv-prijedlog-dnevnik`, `Risk: critical`, evidencija). Izvor je nalog orkestratora na Ductus#2074 (c.7670668032): Daniel 13. 12. 2026. (Ductura Studio II, prototip t. 1, „dodaj sve 3”). Nadogradnja prijedloga nastavnika (SRV-ED42-PRIJEDLOZI, `collaboration.suggestion`) i zapisa primjene (NAS-PROTO-PODRIJETLO-SRV, `collaboration.suggestion_application`). Ugovor je aditivan i unatrag kompatibilan: jedno novo neobavezno polje u odgovoru postojeće rute `evidence.replay.post`; nijedno postojeće polje, bajt segmenta, potpis, format segmenta ni pisanje evidencije se ne mijenja. API 1.345.0.

Dopuna uz API 1.356.0 dovršava stvaranje događaja: stvaranje i prihvaćanje obrađuju kanonske dokumente v1–v4, a vezivanje prepoznaje stvarni podržani format spremljenog segmenta (v2, v3 ili v4). Polje `suggestions` i format odgovora ostaju isti.

Dopuna od 14. prosinca 2026. razdvaja **privatnu poveznicu kandidata pri spremanju** i **javnu oznaku nakon potpisa**. Javna oznaka prihvaćenog prijedloga postoji samo za točnu reviziju čija je vlastita potvrda potpisana i čiji se kanonski hashevi prije i poslije točno podudaraju sa zabilježenom primjenom. To pravilo vrijedi za raspone podrijetla i događaje reprodukcije, jednako za studenta vlasnika i nastavnika.

Kod:

- migracija `db/main/migrations/20261223750000_suggestion_writing_log.sql` (samo čitanje: `app.read_replay_suggestions` i pomoćna `app.replay_segment_revisions`);
- migracija `db/main/migrations/20261223890000_suggestion_supported_segments.sql` (podržani formati segmenta pri vezivanju, uz iste ovlasti i provjere točnih hashova);
- migracija `db/main/migrations/20261223900000_suggestion_signed_publication.sql` (oba javna čitača traže potpisanu potvrdu točne revizije, neovisno o kasnijem napredovanju glave);
- pgTAP `db/main/tests/365-replay-suggestions.sql` i redci u `030-institution-access-matrix.sql`;
- priključak baze `server/database/replay-source.ts` (`createReplaySuggestionReader`, `suggestionsResult`), popis čitanja rada `server/database/access-log/work-read-paths.ts`;
- stranica reprodukcije `server/evidence/replay.ts` (`readReplayPage`), HTTP rub `server/http/evidence-replay.ts`;
- ruta `server/contracts/routes/evidence.ts`, vektori `server/contracts/vectors/evidence.replay.post.json`;
- lažni dev server `packages/test-fakes/dev-server/evidence-routes.ts` (ne veže prijedloge, pa uvijek šalje `{}`);
- stvarni HTTP i PostgreSQL put dokumenta v4 sa segmentom v2: `server/http/suggestions/versioned.pg.integration.test.ts`; zasebna regresija baze: `server/database/suggestions/suggestions.pg.integration.test.ts`.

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

- Ključ je hash segmenta **na toj stranici** čija je revizija točno prihvaćeni prijedlog: zapis primjene iz prihvaćanja (hash stanja prije i točnih bajtova poslije) privatno je vezan studentovim vlastitim spremanjem evidencije (`bind_suggestion_application`) uz reviziju čiji su kanonski hashevi prije i poslije točno ti. Segment mora imati podržanu shemu v2, v3 ili v4 i vlastitu potvrdu u stanju `signed`, iste sheme, vezanu uz upravo taj segment, reviziju, paket, rad, ustanovu i vlasnika. Čitanje te odnose i hasheve ponovno provjerava. Potpis druge revizije, uključujući reviziju jednakog sadržaja ili trenutačnu glavu paketa, ne daje oznaku nepotpisanom cilju.
- `kind`: zatvoren popis, zasad samo `accepted_suggestion` („prihvaćen prijedlog mentora”).
- `suggestionId`: ID prijedloga iz `collaboration.suggestions-list.post`.
- `authorRole`: uloga autora u odnosu prema radu, nikad identitet. Prijedlog može napisati samo nastavnik rada (`create_suggestion`), pa je vrijednost `teacher`.
- `anchor`: sidro na kojem je prijedlog napravljen (šest polja, kao u popisu prijedloga).
- `beforeRevision`: verzija „prije prijedloga”, revizija neposredno prije one koja nosi prijedlog. Njezin tekst je kontrolna točka te revizije: u reprodukciji je to `initialDocumentHash` segmenta, a u popisu verzija (`work.versions.get`) stavka `checkpoint` s tom revizijom.
- Segment bez unosa ne nosi prihvaćen prijedlog. Unosi segmenata izvan stranice se ne šalju.
- Polje je neobavezno u ugovoru zbog klijenata starijih verzija; ovaj poslužitelj ga šalje uvijek (prazno `{}` kad nema događaja).

## Stvaranje, privatna poveznica i javna oznaka

1. Nastavnik rada stvara prijedlog izravnom rutom prijedloga ili uz komentar. Poslužitelj provjerava točne JCS bajtove trenutačnog dokumenta v1–v4, njegov SHA-256, citat, kontekst i granice sidra. Inline atom može stajati uz raspon; citat koji presijeca atom odbija se.
2. Student vlasnik prihvaća prijedlog jednom. U istoj transakciji poslužitelj računa točan rezultat u istoj shemi dokumenta te sprema hash prije, hash poslije i raspon. Novi tekst nasljeđuje stilske oznake prvog uklonjenog znaka. U v4 ne nasljeđuje njegovo podrijetlo `paste`/`imported`; netaknuti tekst, atomi, izvori, `sourceId`, naslovnica i drugi blokovi ostaju očuvani.
3. Klijent sprema samo tu zamjenu u zasebnom segmentu između dovršenih prethodnih izmjena i sljedećih izmjena. Format segmenta određuju stvarni događaji: obična izmjena `editor` koristi `ductus-evidence-segment-v2`, i kada su dokument i transakcije v4. Segment v4 bez stvarnog svojstva v4 kanonski čitač odbija. Rezervirani `applied-suggestion` ostaje odbijen u svim verzijama.
4. Spremanje revizije, stvaranje potvrde i pokušaj privatnog vezivanja odvijaju se u istoj transakciji. Vezivanje čuva ovlasti studenta vlasnika, ustanovu, trenutačnu reviziju, točne hasheve prethodne i nove revizije te najviše jednu primjenu po reviziji. Time se sačuva identitet prihvaćenog prijedloga koji je student upravo spremio. Polja `suggestion_application.revision` i `bound_at` označavaju tu privatnu poveznicu i vrijeme njezina nastanka; ne označavaju dovršen potpis ni javnu objavu.
5. Potvrda pri odgođenom potpisivanju može ostati `pending_signature`. Dok čeka, ni `collaboration.suggestion_origin_ranges` ni `app.read_replay_suggestions` ne vraća javnu oznaku te primjene. Odluka o prihvaćanju u popisu prijedloga ostaje prihvaćena.
6. Postojeći potpisni put dovršava upravo tu potvrdu. Oba javna čitača pri sljedećem čitanju daju istu jednu oznaku, uz ponovnu provjeru točnih odnosa i hashova. Ciljna revizija može biti povijesna: novija glava rada ne sprečava objavu nakon potpisa cilja. Ponavljanja commita i potpisa ne stvaraju drugu oznaku i ne prevezuju kandidata na kasnije prihvaćen prijedlog jednakih hashova. Worker ne odabire prijedlog niti dobiva nove ovlasti nad primjenama.

Miješani segment koji uz prihvaćenu zamjenu sadrži dodatnu studentsku izmjenu može biti valjana evidencija rada, ali ne odgovara točnim zabilježenim hashovima primjene. Zato ostaje bez oznake prijedloga i bez pripisivanja ostalih izmjena nastavniku. Prijedlog je u popisu i dalje prihvaćen. To je provjera integriteta koju zasebno spremanje zamjene zadovoljava.

## Pristup i dosljednost

- Iste osobe i isti presjek predaje kao `app.read_replay_source` i `app.read_replay_sessions`: student vlasnik i nastavnik zadatka (C-23); svi ostali dobivaju isto što i za nepostojeći rad (bez redaka, ruta 404 već na izvoru). Vlasnik i nastavnik dobivaju iste bajtove (PRODUCT §5 pravilo 5). Nastavnikovo čitanje upisuje se u `audit.access_log` kao `replay`, vlasnikovo ne.
- Od migracije `20261229200000` (pgTAP `543`) čitanje uspoređuje glavu zapisa sa zadnjim segmentom, kao `app.read_process_summary_source`; kad se razlikuju, odgovor je bez redaka.
- Uz valjan spremljeni sadržaj i kontekst, čekajuća potvrda sama po sebi ne mijenja HTTP 200 reprodukcije, njezine segmente ni povijest. Izostaje samo unos nepotpisane primjene u `suggestions`; ostali potvrđeni unosi ostaju. Nakon potpisa unos se može pojaviti pri ponovnom čitanju iste stranice. Odgovor čitanja podrijetla do tada ne sadrži taj raspon.
- Događaji se čitaju nakon popisa zapisa, kao razrješenja (`resolutions`), a prije sesija pisanja, koje potvrđuju presjek cijele stranice; čitač koji ne uspije ruši cijelu stranicu (503), nikad stranicu bez događaja. Neispravan redak (hash, ID, uloga, sidro, revizija) daje 503.
- `app.replay_segment_revisions` izvršava samo `ductus_identity` (vlasnik `ductus_evidence`), `app.read_replay_suggestions` samo `ductus_app` (vlasnik `ductus_identity`); ustanova dolazi iz sesije, nikad iz parametra. Runtime uloge nemaju izravan pristup privatnoj poveznici. Javna provjera potpisa ne dodaje prava na tablicama ni ovlasti workeru.

## Granice

- Tekst rada i dalje mijenja samo student: prihvaćanje vraća točne bajtove za njegov `live.document.put`, a lanac piše njegov klijent. Nastavnik nikad ne piše dokument ni hash lanac; zapis primjene i oznaka uz lanac ne zamjenjuju studentovo spremanje dokumenta.
- Zastario prijedlog (citat se promijenio) i dalje je 409 pri prihvaćanju, kao prije; ne ostavlja zapis primjene ni događaj, a dokument, stanje uživo i lanac ostaju nepromijenjeni.
- Bez zaključivanja o autorstvu: događaj kaže samo što je student prihvatio i gdje. Ne računa se udio, postotak ni oznaka osobe.
- Format segmenta se ne mijenja: rezervirani izvor `applied-suggestion` (D-34) ostaje odbijen u v2, v3 i v4. Događaj stoji uz lanac (vezan hashevima revizije), ne u bajtovima segmenta.

## Otvoreno

- Uloga autora razlikuje samo `teacher`. Razlikovanje mentora rada od nastavnika kolegija traži zapis uloge pri stvaranju prijedloga (nova migracija na `collaboration.suggestion`) i proširenje zatvorenog popisa, što je prijelomna promjena odgovora; ide zasebnim zadatkom uz odluku.
