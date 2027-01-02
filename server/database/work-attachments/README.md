# Privitci rada

Port privitaka rada studenta (SRV-10B; migracija `20261120233000_work_attachment.sql`): slike dokumenta. Blok slike u shemi v4 imenuje privitak s `attachmentId` i `attachmentSha256` (ugovor `docs/contracts/document-schema-v4.md` §5), a bajtovi slike nikad nisu u dokumentu. Redak privitka kaže kojem radu pripada (zadatak i student), vrstu datoteke (PNG ili JPEG), veličinu, SHA-256 točnih bajtova, prirodnu veličinu u pikselima (ako je poznata) i oznaku pohrane koju je adapter pohrane vratio.

## Što radi

`createWorkAttachments(withActor)` daje pozive, svaki u jednoj transakciji kroz RPC, nikad izravno u tablicu:

- `add(token, input)`: student rada bilježi privitak čije je bajtove poslužitelj već pohranio; isti bajtovi (isti SHA-256) u istom radu vraćaju postojeći redak (`created: false`), pa je ponovni pokušaj siguran;
- `list(token, assignmentId, studentId)`: privitci jednog rada redom upisa; `studentId` prazan za vlastiti rad, inače rad studenta kojemu je pozivatelj čitatelj (nositelj ili suradnik kolegija, nastavnik grupe, mentor);
- `read(token, attachmentId)`: jedan privitak po id-u, za put koji čita bajtove (prikaz, izvoz, rekonstrukcija); pripadnost radu provjerava se iz odnosa pozivatelja prema radu tog retka, nikad iz dokumenta (C-23). `namesWithheld` kaže jesu li ovom čitatelju imena zadatka skrivena (`namesWithheld` iz `../work-ref`), pa ruta šalje sliku bez opisa i metapodataka. Kad izvornik ima zamućenu kopiju, tko nije autor dobiva redak kopije (vrsta, veličina, otisak i pohrana) pod traženim id-om, uz `blurred: true`, osim ako je izvornik u verziji predanoj prije prve kopije;
- `addBlur(token, input)`: autor svoju sliku označava kao zamućenu kopiju druge svoje slike istog rada, ili slike koja je ostala na uređaju (`originalAttachmentId: null`); ponovljen zapis daje `created: false`;
- `listBlurs(token, assignmentId)`: autor čita te zapise svojeg rada;
- `addOrigin(token, input)`: uz dodanu sliku zapisuje SHA-256 primljene datoteke, vrijeme iz nje i vrste uklonjenih podataka (TEH-88); prva datoteka vrijedi, kasnija ista slika daje `created: false`;
- `listOrigins(token, assignmentId)`: autor čita te zapise svojih slika (pgTAP 598).

Privitak se ne mijenja i ne briše (okidač u bazi): spremljena revizija dokumenta ga može imenovati. Granice: do 5 MiB po privitku, do 200 privitaka i 100 MiB po radu. Ishodi su vrijednosti, ne iznimke: ZD401 `unauthorized`, ZD403 `not_found` (jedan odgovor za svako odbijanje), ZD422 `invalid_input`; sve ostalo se baca. Spremljeni redak potvrđuje se unutar transakcije, pa pogrešan odgovor poništava upis. Testovi: `work-attachments.test.ts`; ovlasti i oblik u bazi pokrivaju `db/main/tests/030-institution-access-matrix.sql` (odjeljak 1g) i `156-work-attachment.sql`, a zamućivanje `583-work-attachment-blur.sql`.

## Tko ga zove

Ruta privitaka rada (sljedeći korak, traka ugovora) preko `server/database/index.ts`: pohrani bajtove kroz adapter pohrane, izračuna SHA-256 i vrstu iz samih bajtova, pa zove `add`.

## Koje podatke dira

Tablice `institution.work_attachment`, `institution.work_attachment_blur` i `institution.work_attachment_origin` (samo za dodavanje) glavne baze, samo kroz RPC-ove `institution` koje zovu gornji pozivi. Student i ustanova dolaze samo iz sesije.

## Što izvozi

`createWorkAttachments`, `isWorkAttachmentMediaType`, `WORK_ATTACHMENT_MAX_BYTES`, `WORK_ATTACHMENT_SVG_MAX_BYTES`, `WORK_ATTACHMENTS_MAX_BYTES`, `WORK_ATTACHMENTS_MAX_COUNT` (granice cijelog rada; provodi ih baza, a `server/http/attachments/usage.pg.integration.test.ts` provjerava da su iste), `WORK_ATTACHMENT_MEDIA_TYPES` i tipove `WorkAttachment`, `WorkAttachmentRecord`, `WorkAttachmentInput`, `WorkAttachmentAdd`, `WorkAttachmentList`, `WorkAttachmentRead`, `WorkAttachmentMediaType`, `WorkAttachments`.

## Što ne smije uvoziti

Ništa osim tipa `WithActor` i `../work-ref` iz `server/database` (karta servera).

SLIKA-SVG-SRV (migracija `20261224800000_work_attachment_svg`): privitak smije biti i `image/svg+xml` do 512 KiB (`WORK_ATTACHMENT_SVG_MAX_BYTES`), koji je poslužitelj prije spremanja sanitizirao. Tablica tu granicu drži i provjerom `work_attachment_svg_size_check`; `add_work_attachment` zadržava potpis, prava i retke matrice pristupa (pgTAP 402).
