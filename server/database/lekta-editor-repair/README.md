# Lektin popravak u editoru (postavka po fakultetu)

Port postavke „Lektin popravak u editoru” (LM-POPRAVI-SRV; migracija `20261225550000_lekta_editor_repair.sql`; ugovor `server/contracts/routes/lekta-editor-repair.ts`).

`createLektaEditorRepair(withActor)` daje tri poziva, svaki u jednoj transakciji kroz RPC, nikad izravno u tablicu:

- `list(token)`: administrator aplikacije čita svaki postavljeni fakultet s njegovom postavkom, po nazivu;
- `set(token, slug, enabled)`: administrator aplikacije uključuje ili isključuje popravak za jedan fakultet, imenovan slugom; ista vrijednost ne mijenja ni vrijeme zadnje promjene;
- `mine(token)`: bilo koji prijavljeni račun čita postavku svojeg fakulteta (editor pita treba li ponuditi popravak; administrator ustanove je vidi).

Zadano je isključeno. Administrator ustanove postavku vidi, ali je ne mijenja. Popravci se ne broje i ne naplaćuju. Ishodi su vrijednosti, ne iznimke: ZD401 `unauthorized`; ZD403 `forbidden` (popis, promjena); ZD422 `invalid_input` (promjena); sve ostalo se baca. Ovlasti u bazi: `db/main/tests/418-lekta-editor-repair.sql`; testovi porta: `lekta-editor-repair.test.ts`.
