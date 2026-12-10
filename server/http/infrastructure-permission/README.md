# infrastructure-permission

Dopuštenje „infrastruktura” (SRV-DOPUSTENJE-INFRA, Ductus#2064): nije nova uloga, nego zasebna dodjela postojećem računu (mrežni inženjer na snazi ili potvrđeni administrator ustanove).

- `GET /api/v1/ops/infrastructure-permissions`: operaterov popis dodjela na snazi i dnevnik dodjela i opoziva.
- `POST /api/v1/ops/infrastructure-permissions`: operater dodjeljuje dopuštenje (`{"userId": "<uuid>"}`); dodjela na snazi ostaje kakva jest.
- `POST /api/v1/ops/infrastructure-permissions/revocations`: operater opoziva dodjelu na snazi.
- `GET /api/v1/infrastructure/permission`: provjera vlastitog dopuštenja; 403 bez dodjele na snazi. Istu provjeru (`identity.infrastructure_viewer()`) koriste rute prikaza infrastrukture.

Operaterske putanje prolaze korake 3 i 8 (mreža, popis operatera, drugi faktor), a baza odbija račun bez operaterskog retka na snazi. Svaka dodjela i opoziv upisuju se u `audit.infrastructure_permission_event` (samo dodavanje), a promjena ide i u zapis `operator.infrastructure_permission_changed`. Montira ih `server/server.ts`.
