# Ugovor kriterija uz komentar, verzija 1

Status: nacrt. Kartica: OC-22 (komentar nosi i mjesto u tekstu i kriterij rubrike).

## Ruta

`POST /api/v1/comment-criteria`, operacija `collaboration.comment-criterion.post`. Dodatna ruta: postojeći ugovor dobiva samo neobavezno polje `criterion` u odgovorima `collaboration.comments.post` (`list`) i `work.comment-drafts.get`.

| Tijelo                                                                                        | Učinak                         | Odgovor |
| --------------------------------------------------------------------------------------------- | ------------------------------ | ------- |
| `{ "criterion": { "rubricVersion", "criterionId" }, "documentId": string, "threadId": uuid }` | nastavnik veže nit uz kriterij | 204     |
| `{ "criterion": null, "documentId": string, "threadId": uuid }`                               | nastavnik uklanja vezu s niti  | 204     |

Tijelo ima točno ta tri ključa i najviše 2 KiB. Nit ima najviše jedan kriterij: nova veza zamjenjuje staru, a ista veza još jednom ništa ne mijenja. Kriterij mora biti u važećoj verziji rubrike zadatka; verzija 0 su šest zadanih kriterija dok nastavnik nije spremio svoju rubriku.

Veza kaže samo o čemu je komentar. Ne nosi razinu, bodove ni ocjenu, ne mijenja objavljenu povratnu informaciju i ništa u predanom radu.

Klijent za novi komentar prvo stvara nit ili nacrt, a zatim s dobivenim id-jem niti šalje vezu.

## Čitanje

`criterion` je `{ rubricVersion, criterionId, title }` na prvom komentaru niti (`position` 1), uz `anchor`; inače `null`. U verziji 0 `title` je ključ poruke `workingCriteria.<id>`, kao u studentovoj rubrici.

- Nastavnik koji čita rubriku zadatka vidi vezu uvijek, i nakon nove verzije rubrike.
- Student je vidi samo dok rubrika koju sada čita ima isti kriterij s istim naslovom; inače dobiva `null`.
- Veza na nacrtu vidi se samo autoru nacrta i ostaje na komentaru nakon objave.

## Pristup

Odlučuje odnos prema radu pri svakom pozivu (C-23). Student vlasnik rada i nastavnik koji ne čita rubriku zadatka dobivaju 403 `forbidden`. Svi ostali, nit drugog rada, tuđi nacrt i nepostojeća nit daju 404 `not_found`. Kriterij koji nije u važećoj verziji je 422 `invalid_input`. Razriješena nit i nit koju je otvorio student su 409 `conflict`.

Ostale greške: 400 `invalid_json`, 401 `unauthorized`, 403 zaštita mutacije, 415 `unsupported_media_type`, 503 `unavailable`.

## Baza

Migracije `20261231220000_comment_thread_criterion.sql` (stupci `rubric_version` i `criterion_id` na `collaboration.comment_thread`, funkcije `set_comment_thread_criterion`, `list_comments_v4` i `list_comment_drafts_v2`) i `20261231220100_validate_comment_thread_criterion.sql`. pgTAP: `db/main/tests/574-comment-thread-criterion.sql` i retci u `030`, `050` i `051`.
