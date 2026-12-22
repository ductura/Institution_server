# operator-actions

Dnevnik radnji operatera (NF-O-DNEVNIK-SRV, Ductus#2071), dvije rute za čitanje:

- `GET /api/v1/ops/operator-actions`: operater čita sve retke, najnoviji prvi; `?institutionId=<uuid>` daje samo retke te ustanove, nepoznata ustanova je 404, svaki drugi upit 422.
- `GET /api/v1/institution/operator-actions`: potvrđeni administrator čita retke svoje ustanove (iz sesije), nikad tuđe i nikad retke bez ustanove; upit je 422.

Druga inačica obiju ruta (ARH-S9d), `GET /api/v1/ops/operator-actions-v2` i `GET /api/v1/institution/operator-actions-v2`, ima isti upit, pristup i oblik unosa, a uz sedam vrsta postojećih ruta vraća i `institution_branding`, `infrastructure_permission` i `app_state`. Promjena stanja aplikacije (`app_state`) tiče se svih ustanova: operater je čita jednom, s `institutionId: null`, a administrator kao redak svoje ustanove, od njezina nastanka. Postojeće rute te tri vrste izostavljaju jer im je ugovor zatvoren. Isporučuje se tek kad je web PR #2881 u upotrebi: web nove vrste vidi samo ako čita drugu inačicu.

Operaterska putanja prolazi korake 3 i 8, a baza odbija račun bez operaterskog retka na snazi (403). Nijedna ruta ne piše dnevnik: zapis nastaje u SQL funkciji koja radnju izvodi, u istoj transakciji. Alarm, prijava problema, iskorištenje koda i izlazak ustanove (okidačem) pišu u `audit.operator_action_log`; stvaranje ustanove i prvi administrator čitaju se iz `audit.institution_onboarding_event`. Montira ih `server/server.ts`.
