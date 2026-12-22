# Ugovor polja „Mjesto” u komentaru nastavnika, verzija 1

Status: nacrt (ED-OGL-18-MJESTO-SRV). Izvor: nalog Ductus#2077 c.7944254284; ogledni rad Ductura_Editor_V2_1, `review.js:21-25,33-37` (`composeComment`, `commentAnchors`); otvoreno pitanje 1 u WEB `docs/plan/provjera/ed-ogl-18.md`.

## Polje „Mjesto” i zapis

| Izbor u oglednom radu         | Ruta                                             | Zapis                                    |
| ----------------------------- | ------------------------------------------------ | ---------------------------------------- |
| Cijeli rad                    | `collaboration.comments.post` `create` (postoji) | `anchor: null`, `place: null`            |
| Označeni tekst                | `collaboration.comments.post` `create` (postoji) | `anchor` je sidro teksta                 |
| Naslov rada                   | `collaboration.placed-comment.post`              | `place: { type: "title", quote }`        |
| Trenutačni odlomak ili objekt | `collaboration.placed-comment.post`              | `place: { type: "node", nodeId, quote }` |
| Odabrani čvor s popisa        | `collaboration.placed-comment.post`              | `place: { type: "node", nodeId, quote }` |

Sidro teksta ne može zapisati naslov (nije čvor dokumenta), odlomak dulji od 500 znakova ni objekt bez teksta (slika, tablica). Zato je `place` zaseban zapis. Takva nit ima `anchor: null`, pa je klijent koji ne poznaje `place` prikazuje kao opći komentar i nikad ne dobiva sidro nepoznatog oblika.

## Ruta

`POST /api/v1/placed-comments`, operacija `collaboration.placed-comment.post`. Postojeće rute se ne mijenjaju, osim novog neobaveznog polja `place` u odgovoru `list`.

| Polje        | Vrijednost                                                                 |
| ------------ | -------------------------------------------------------------------------- |
| `body`       | tekst komentara, kao za `create`                                           |
| `documentId` | rad                                                                        |
| `place`      | `{ "type": "title", "quote" }` ili `{ "type": "node", "nodeId", "quote" }` |
| `revision`   | revizija rada, obavezna, kao za nastavnikov `create`                       |
| `kind`       | neobavezno: `must`, `sugg`, `q` ili `praise`                               |

Tijelo ima točno te ključeve i najviše 16 KiB. Odgovor je 200 `{ "id" }` (nit). Zaglavlje `ductus-shown-state` vrijedi kao za `create`.

## Citat (`quote`)

`quote` je ono što nastavnik na tom mjestu vidi. Klijent ga računa istim pravilom kao poslužitelj, a poslužitelj ga uspoređuje sa sadašnjim radom. Razlika je 409 i ništa se ne zapisuje.

- **Naslov:** naslov koji je student upisao u podatke rada (`work-profile` `title`), a dok ga nema, naslov zadatka. Od 1 do 500 znakova.
- **Čvor:** prvih 500 znakova (kodnih točaka) teksta čvora, bez obrezivanja razmaka:
  - odlomak, naslov poglavlja, stavka popisa, citat i blok koda: spojeni tekst; navod, fusnota i ostali umetci ne dodaju ništa, kao kod sidra teksta;
  - okvir (`box`): njegovi odlomci odvojeni znakom novog retka; i odlomak unutar okvira može biti mjesto;
  - formula: njezin izvor (`tex`);
  - tablica i slika: njihov naslov, a bez naslova prazan tekst;
  - prijelom stranice ne prima komentar (409).

`list` na prvom komentaru niti vraća `place` kako je zapisan. Kad rad na tom mjestu više nema taj citat, klijent prikazuje da je mjesto izmijenjeno; poslužitelj zapis ne mijenja.

## Pristup

Odlučuje odnos prema radu pri svakom pozivu (C-23), prije nego što se pogleda išta drugo. Piše samo nastavnik rada (kolegij ili mentorstvo). Student vlasnik rada, svi ostali, rad druge ustanove i nepostojeći rad dobivaju isti 403 `forbidden`, kao za `create`. Popis čitaju obje strane rada.

Greške: 400 `invalid_json`, 401 `unauthorized`, 403 `forbidden` i zaštita mutacije, 409 `conflict`, 415 `unsupported_media_type`, 422 `invalid_input`, 503 `unavailable`.

## Baza

Migracija `20261227280000_comment_named_place.sql`: stupac `collaboration.comment_thread.place` (nikad uz `anchor`), provjera oblika `collaboration.is_comment_place(jsonb)`, funkcija `collaboration.create_placed_comment(text, text, jsonb, bigint, text)` i popis `collaboration.list_comments_v3(text)` (obje SECURITY DEFINER, prazan `search_path`, samo `ductus_app`). Kao i komentar, ništa od toga ne piše dokument, reviziju, segment, potvrdu primitka ni hash. pgTAP: `db/main/tests/431-comment-named-place.sql` i retci u `030`, `050` i `051`.

## Granice

- Nit na naslovu ili čvoru ne prima dodatna mjesta (`collaboration.comment-place.post` daje 409, kao za opći komentar) ni prijedlog zamjene teksta.
- U planu dorade takva se nit veže kao opći komentar: `threadId` bez `nodeId`.
- Nacrti komentara (`create_comment_draft_v2`) i studentovo pitanje mentoru nemaju `place`.
- WEB vezivanje polja „Mjesto” i prikaza `place` zaseban je zadatak nakon izvatka ugovora.
