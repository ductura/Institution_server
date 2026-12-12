# HTTP za administratora aplikacije

`GET /api/v1/app-admin` (APP-ADMIN-PRIJAVA, Ductus#2071) je vlastita provjera računa: 200 s `kind` (`app_admin`), `since` (od kada je redak u `identity.app_admin` na snazi) i `rights` (ćelije tablice dopuštenja v2 za vrstu računa `app_admin` koje nisu `none`, redom iz `ACTIONS`). `rights` je gornja granica; svaku radnju odlučuje baza.

Administrator aplikacije prijavljuje se običnim AAI@EduHr računom (D-09); račun to postaje samo retkom u `identity.app_admin` koji vlasnik platforme upiše izvan aplikacije. Bez kolačića sesije 401 `unauthorized`, s tuđim podrijetlom 403, s bilo kojim upitom 422, svaki račun koji nije administrator aplikacije 403 (odlučuje baza, `app.my_app_admin()`), odgovor izvan ugovora ili greška 503. Odgovor nosi `Cache-Control: no-store`. Montira ga `server/server.ts`.
