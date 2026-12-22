# server/http/work-conclusion

Rute završnog osvrta mentora na predani rad (SRV-PREDANO-4, Ductus#2071 c.7667121802).

- `GET /api/v1/teacher/works/{documentId}/conclusion` vraća `{draft, published}`: vlastiti nacrt pozivatelja (`{text, updatedAt}` ili `null`) i zadnju objavu rada (`{text, publishedAt}` ili `null`).
- `PUT` istog puta prima `{text}` i zamjenjuje nacrt; `null` ga briše. Tekst: NFC, barem jedan znak koji nije razmak, bez kontrolnih znakova osim novog retka i tabulatora, bez dvosmjernih znakova, najviše 8000 znakova; inače 422.
- `POST .../conclusion/publish` objavljuje vlastiti nacrt (bez tijela). Bez nacrta ili za nepredan rad 409.
- `GET /api/v1/works/{documentId}/conclusion` daje studentu vlasniku rada zadnju objavu `{text, publishedAt}`; prije objave 404.
- Student, drugi korisnik, nepoznat rad i nevaljan ID dobivaju isti 404; nevaljana sesija 401.
- Nema ocjene; ništa ne dira predaju, dokument ni dnevnik pristupa.

## Zaključani nacrt, paket i izvoz (SRV-PREDANO-6)

Dopuna prijedloga LAB-EDITOR (Ductus#2071 c.7667436658). Nove rute stoje uz četiri gornje, koje zadržavaju svoj ugovor:

- `GET /api/v1/teacher/works/{documentId}/conclusion/draft` vraća `{draft: {text, rev, updatedAt} | null, published: paket | null}`.
- `PUT` istog puta prima `{text, rev}`: sprema (ili s `text: null` briše) nacrt samo ako je `rev` revizija nacrta koju pozivatelj drži (`null`: nema nacrta). Svaka druga revizija daje 409 i ne mijenja ništa. Revizije dolaze iz jedne sekvence, pa se ni nakon brisanja ne ponavljaju.
- `POST .../conclusion/packages` prima `{rev}` i objavljuje nacrt te revizije kao nepromjenjiv paket `{id, version, text, publishedAt, contentSha256}`. Ista revizija ponovno vraća isti paket i ne dodaje ništa. Nacrt s tekstom zadnjeg paketa vraća taj paket. Zastarjela revizija, nema nacrta, nepredan rad i istodobna objava daju 409.
- `GET .../conclusion/export` (nastavnik rada) i `GET /api/v1/works/{documentId}/conclusion/export` (student vlasnik) daju datoteku `zavrsni-osvrt-v{version}.json` sa samo objavljenim poljima zadnjeg paketa (`format: ductura.work-conclusion.v1`). Prije prve objave 404. Nacrt, revizija nacrta, autor i ocjena nikad ne izlaze.

## Objava za viđenu predaju (ARH-C1)

- `POST .../conclusion/packages` prima i neobavezni `expectedSubmissionId`, a `POST .../conclusion/publish/submission` točno `{expectedSubmissionId}`. Objava vrijedi samo za predaju koju je nastavnik vidio (`null`: vidio je rad bez predaje); druga predaja ili nijedna daje 409 i ništa se ne upisuje. Tko nije nastavnik rada dobiva isti 404, kakav god id poslao.
- Druga je ruta nova jer postojeća objava nema tijelo ni 400, 415 i 422, a novi odgovori na staroj ruti bili bi lomljiva promjena.
- `PUT .../conclusion/submission` (`teacher.work-conclusion-for-submission.put`) sprema nacrt samo za viđenu predaju: tijelo `{text, expectedSubmissionId}`, polje je obavezno, `null` znači rad bez predaje. `PUT .../conclusion/draft` prima isto polje kao neobavezno. Razlika daje 409 i nacrt ostaje kakav je bio.
