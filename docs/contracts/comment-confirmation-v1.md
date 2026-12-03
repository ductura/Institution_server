# Ugovor potvrde obaveznog komentara, verzija 1

Status: nacrt (SRV-ED-KOM-POTVRDA). Izvor: Ductus#2063 c.7384025394, ED-CIJELI stavka 5 (D47; lab BLOK c.7345805273, `docs/nalazi/paritet-editor-3.md` u WEB grani `ed/cijeli-editor`).

## Ruta

`POST /api/v1/comment-confirmation/{action}`, operacija `collaboration.comment-confirmation.post`, uz postojeći `collaboration.comments.post`. Dodatna ruta: postojeći ugovor se ne mijenja, osim novog neobaveznog polja `confirmed` u odgovoru `list`.

| Radnja      | Tijelo                                         | Učinak                                                                                                          | Odgovor |
| ----------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------- |
| `confirm`   | `{ "threadId": uuid }`                         | nastavnik potvrđuje rješenje niti                                                                               | 204     |
| `send-back` | `{ "note": string \| null, "threadId": uuid }` | nastavnik vraća nit studentu; nit se ponovno otvara, a napomena (ako je ima) postaje nastavnikov odgovor u niti | 204     |

Tijelo ima točno ključeve svoje radnje i najviše 16 KiB. Napomena je tekst komentara (1 do 2000 znakova, NFC, bez kontrolnih znakova osim novog retka i tabulatora, bez znakova smjera) ili `null` za vraćanje bez napomene.

Klijent u editoru (`comments/port.ts`, `model.ts` u WEB-u) preslikava `port.confirm(workId, commentId)` u `confirm` s `threadId: commentId`, a `port.sendBack(workId, commentId, note)` u `send-back` s `note: note.trim() || null`. Nakon odgovora 204 klijent ponovno čita `collaboration.comments.post` `list`, kao za razrješenje (B-6).

## Kad nit čeka potvrdu

Nit čeka potvrdu kad je razriješena (`state: "resolved"`), još nije potvrđena i otvara je objavljeni nastavnički komentar vrste `must` (`mandatory: true`), kao `needsConfirmation` u klijentu. Za svaku drugu nit (otvorena ili odgovorena, druga vrsta, studentova, već potvrđena) obje radnje daju 409 `conflict`.

Svaka promjena stanja niti briše raniju potvrdu: razrješenje, ponovno otvaranje (`reopen`) i vraćanje. Potvrđena nit se ne vraća radnjom `send-back`; za to služi `reopen`.

`list` uz svaki komentar vraća `confirmed` (`true` kad je rješenje niti potvrđeno, inače `false`), isto za sve komentare niti i za obje strane. Polje ne otkriva tko je ni kada potvrdio. Klijent ga čita kao `confirmed: thread.confirmed ? true : null`.

## Pristup

Odlučuje odnos prema radu pri svakom pozivu (C-23), kao za razrješenje: radnje smije samo nastavnik rada (kolegij ili mentorstvo). Student vlasnik rada dobiva 403 `forbidden`. Svi ostali, nit druge ustanove, nit koju student još ne vidi (nacrt) i nepostojeća nit daju 404 `not_found`.

Greške: 400 `invalid_json`, 401 `unauthorized`, 403 `forbidden` i zaštita mutacije, 404 `not_found` (i nepoznata radnja), 409 `conflict`, 415 `unsupported_media_type`, 422 `invalid_input`, 503 `unavailable`.

## Baza

Migracija `20261221500000_komentar_potvrda.sql`: stupci `confirmed_at` i `confirmed_by` na `collaboration.comment_thread` (provjera: potvrda ima nastavnika i stoji samo na razriješenoj niti), funkcije `collaboration.confirm_comment_thread(uuid)` i `collaboration.send_back_comment_thread(uuid, text)` (SECURITY DEFINER, samo `ductus_app`), `collaboration.set_thread_state` briše potvrdu, a `collaboration.list_comments` vraća stupac `confirmed`. Kao i komentar, ništa od toga ne piše dokument, reviziju, segment, potvrdu primitka ni hash. pgTAP: `db/main/tests/312-comment-confirmation.sql` i retci u `030`, `050` i `051`.

## Otvoreno

- Nit razrješava samo nastavnik (`collaboration.set_thread_state`, od 20261017120000); student je ne može označiti riješenom. Stanje „čeka potvrdu” zato nastaje kad nastavnik razriješi obaveznu nit. Da student sam označi rješenje (prototip `comments2`, D47) traži promjenu prava razrješenja i ide zasebnim zadatkom uz odluku vlasnika.
