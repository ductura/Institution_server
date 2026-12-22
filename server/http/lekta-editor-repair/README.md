# Lektin popravak u editoru: HTTP rub

Rute postavke „Lektin popravak u editoru” po fakultetu (LM-POPRAVI-SRV; ugovor `server/contracts/routes/lekta-editor-repair.ts`; port `server/database/lekta-editor-repair/`).

- `GET /api/v1/app-admin/lekta-editor-repair`: administrator aplikacije čita svaki fakultet s postavkom; svi ostali dobivaju 403.
- `PUT /api/v1/app-admin/lekta-editor-repair/{slug}`: administrator aplikacije uključuje ili isključuje popravak za jedan fakultet, tijelo je točno `{enabled}`; svi ostali, i administrator tog fakulteta, dobivaju 403. Tijelo ili slug izvan ugovora daju 422 prije baze, a slug koji ne pripada nijednom fakultetu daje 422 iz baze.
- `GET /api/v1/lekta/editor-repair`: bilo koji prijavljeni račun čita postavku svojeg fakulteta.

Čitanje s drugog sitea daje 403, bez sesije 401, a iznimka 503 bez pojedinosti. Testovi: `lekta-editor-repair.integration.test.ts`.
