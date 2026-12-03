# Ugovor komentara na više mjesta, verzija 1

Status: nacrt (SRV-ED-KOM-VISE-MJESTA). Izvor: Ductus#2063 c.7386231250, ED-CIJELI stavka 7 (D56; lab BLOK c.7345805273, `docs/nalazi/paritet-editor-3.md` u WEB grani `ed/cijeli-editor`).

## Ruta

`POST /api/v1/comment-places`, operacija `collaboration.comment-place.post`, uz postojeći `collaboration.comments.post`. Dodatna ruta: postojeći ugovor se ne mijenja, osim novog neobaveznog polja `also` u odgovoru `list`.

| Tijelo                                                             | Učinak                                                   | Odgovor |
| ------------------------------------------------------------------ | -------------------------------------------------------- | ------- |
| `{ "anchor": TextAnchor, "documentId": string, "threadId": uuid }` | nastavnik dodaje još jedno mjesto (sidro) niti komentara | 204     |

Tijelo ima točno ta tri ključa i najviše 16 KiB. `anchor` je isto sidro kao za novu nit (`nodeId`, `quote`, `prefix`, `suffix`, `startHint`, `endHint`) i, kao za novu nit, mora točno označiti svoj citat u trenutačnom tekstu rada: `endHint - startHint` različit od duljine citata daje 422, a citat kojeg na tom mjestu nema (ili rad bez teksta) 409.

Klijent u editoru (`comments/port.ts`, `model.ts` u WEB-u) preslikava `port.addPlace(workId, commentId, place)` u tijelo `{ anchor: anchorFor(place), documentId: workId, threadId: commentId }`. Nakon odgovora 204 klijent ponovno čita `collaboration.comments.post` `list` (B-6) i uspjeh prepoznaje po duljem `also` (`x.also.length > c.also.length`).

## Kad nit prima mjesto

Mjesto se dodaje niti koju je otvorio objavljeni komentar nastavnika, koja ima svoje mjesto u tekstu (nije opći komentar) i nije razriješena, kao `abilities(...).addPlace` u klijentu. Za razriješenu nit, opći komentar, nit koju je otvorio student, nacrt, mjesto koje nit već ima (i njezino prvo mjesto) i dvadeset i prvo dodatno mjesto odgovor je 409 `conflict`. Mjesta ostaju kroz razrješenje i ponovno otvaranje; ne brišu se i ne mijenjaju.

`list` na prvom komentaru niti (`position` 1, kao `anchor`) vraća `also`: dodatna mjesta niti redom kojim su dodana, svako kao sidro sa svih šest polja. Na odgovorima i na niti bez dodatnih mjesta `also` je prazan niz. Klijent svako mjesto smješta u tekst kao i glavno (`locate`), a mjesto koje više ne može smjestiti prikazuje kao izgubljeno (`lost`). Polje je isto za studenta i nastavnika i ne otkriva tko je ni kada dodao mjesto.

## Pristup

Odlučuje odnos prema radu pri svakom pozivu (C-23), kao za razrješenje i potvrdu: mjesto smije dodati samo nastavnik rada (kolegij ili mentorstvo). Student vlasnik rada dobiva 403 `forbidden`. Svi ostali, nit druge ustanove, nit drugog rada (`documentId` koji nije rad niti), nit koju student još ne vidi (nacrt) i nepostojeća nit daju 404 `not_found`. Baza odlučuje odnos prije nego što ruta pročita tekst, pa samo nastavnik rada saznaje je li citat u tekstu.

Greške: 400 `invalid_json`, 401 `unauthorized`, 403 `forbidden` i zaštita mutacije, 404 `not_found`, 409 `conflict`, 415 `unsupported_media_type`, 422 `invalid_input`, 503 `unavailable`.

## Baza

Migracija `20261221520000_komentar_vise_mjesta.sql`: tablica `collaboration.comment_thread_place` (nit, ustanova, redni broj 1 do 20, sidro, nastavnik, vrijeme; prisilni RLS samo s vlasničkom politikom, bez prava ijedne uloge izvođenja), funkcija `collaboration.add_comment_thread_place(text, uuid, jsonb)` (SECURITY DEFINER, prazan `search_path`, samo `ductus_app`) i stupac `also` u `collaboration.list_comments`. Kao i komentar, ništa od toga ne piše dokument, reviziju, segment, potvrdu primitka ni hash. pgTAP: `db/main/tests/313-comment-places.sql` i retci u `002`, `030`, `050`, `051` i `231`.

## Otvoreno

- Uklanjanje dodanog mjesta nije dio ove verzije (klijent ga ne nudi).
- WEB vezivanje `port.addPlace` i čitanje `also` u `commentOf` (zaseban WEB zadatak nakon izvatka ugovora).
