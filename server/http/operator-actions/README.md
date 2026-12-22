# operator-actions

Dnevnik radnji operatera (NF-O-DNEVNIK-SRV, Ductus#2071), dvije rute za čitanje:

- `GET /api/v1/ops/operator-actions`: operater čita sve retke, najnoviji prvi; `?institutionId=<uuid>` daje samo retke te ustanove, nepoznata ustanova je 404, svaki drugi upit 422.
- `GET /api/v1/institution/operator-actions`: potvrđeni administrator čita retke svoje ustanove (iz sesije), nikad tuđe i nikad retke bez ustanove; upit je 422.

Operaterska putanja prolazi korake 3 i 8, a baza odbija račun bez operaterskog retka na snazi (403). Nijedna ruta ne piše dnevnik: zapis nastaje u SQL funkciji koja radnju izvodi, u istoj transakciji. Alarm, prijava problema, iskorištenje koda i izlazak ustanove (okidačem) pišu u `audit.operator_action_log`; stvaranje ustanove i prvi administrator čitaju se iz `audit.institution_onboarding_event`. Montira ih `server/server.ts`.
