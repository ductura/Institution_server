# HTTP za predložak rada (SRV-V17-TEMPLATE-ADMIN)

`createWorkTemplateRoutesFor` montira četiri rute nad portom `server/database/work-template`.

- `GET /api/v1/institution/work-templates/{workType}`: administrator ustanove čita zadnju verziju (`current`, `null` dok je nema) i povijest te vrste rada.
- `PUT /api/v1/institution/work-templates/{workType}`: `{expectedVersion, titlePage, sections, citationStyle}` dodaje novu verziju (200); zastarjeli `expectedVersion` je 409, neispravan sadržaj ili nepoznata vrsta rada 422, nastavnik i student 403.
- `GET` i `PUT /api/v1/institution/work-templates/{workType}/v2`: isto, ali `citationStyle` je bilo koji od šest stilova ili `null` („naslijedi”: vrijedi postavka ustanove). Prve verzije ruta i dalje znaju samo `fpzg`; `PUT` bez `/v2` zadržava stil koji je odabrala prethodna verzija.

Ustanova i autor dolaze iz sesije, vrsta rada iz putanje, nikad iz tijela. Test: `work-template.integration.test.ts`.
