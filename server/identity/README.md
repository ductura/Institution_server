# server/identity

Područje iz [karte servera](../../docs/server-map.md) (SRV-1401, DAN-296, plan M1.6). Za sada ima samo mapu `session/`: istek neaktivne sesije i scope matične ustanove pri prijavi.

## Što radi

`session/` (`idle.ts`): `createIdleTracker({ now?, minutesFor?, capacity? })` pamti zadnji prihvaćeni zahtjev svake sesije i kaže je li sesija neaktivna dulje od praga ustanove. Prag je cijeli broj minuta od 15 do 120 (granice postavke `network.session_idle_minutes`, D-298), a bez postavke, uz grešku čitanja ili vrijednost izvan granica vrijedi 30 minuta (`DEFAULT_SESSION_IDLE_MINUTES`). Točno prag je već istek, kao u bazi. Istekla sesija ostaje istekla: novi zahtjev ni veći prag je ne oživljavaju. Sesija koju tracker još nije vidio je aktivna, a njezino mirovanje počinje prvim prihvaćenim zahtjevom. Ulazna točka (`server/server.ts`) predaje tracker s čitačem postavke iz `server/database/settings` (MAIN-FIX-ISTEK).

Ključ je SHA-256 tokena (base64url), nikad sam token. Sat je monotoni (`performance.now()`), pa sat sustava vraćen unatrag ne oživljava sesiju. Zapisi su u memoriji jednog web procesa, kao izazovi WebAuthna ([karta](../../docs/server-map.md)). Zapis neaktivan dva sata uvijek ispada, jer tada sesiju odbija i baza (`app.current_actor()`); preko `IDLE_TRACKER_CAPACITY` (100 000) prvi ispadaju najdulje neaktivni.

`session/home-scope.ts` (IDE-F1-SRV-AAI-SCOPE, Daniel 17. 12. 2026., Ductus#2074 c.7807481355): `homeScopeFromClaims(idToken, userinfo?)` iz provjerenih tvrdnji pružatelja čita scope matične ustanove iz atributa `eduPersonScopedAffiliation` (`<vrijednost>@<scope>`, uz `hrEduPersonAffiliation`). Vrijednost mora biti iz rječnika eduPersona (`SCOPED_AFFILIATION_VALUES`), a scope DNS ime malim slovima s barem dvije oznake, kao `identity.institution.aai_home_org`. Nepoznat, prazan ili dvoznačan scope (dva različita) je `null` i nikad ne odbija prijavu. `schacHomeOrganization` AAI@EduHr ne izdaje, pa se ne čita; scope nikad ne dolazi iz zahtjeva. Prijava (`server/http/auth-flow.ts`) ga predaje `identity.open_session`, koja ga sprema uz sesiju (`identity.session.home_scope`) i osobu (`identity.user_account.home_scope`, scope zadnje prijave) kao neprozirnu oznaku ustanove.

Trajni identifikator osobe (FAK-14-SRV): ako pružatelj izda `hrEduPersonPersistentID`, prijava ga predaje `identity.open_session`, koja njegov SHA-256 veže uz račun (`identity.user_account.persistent_id_hash`). Od tada račun otvara samo prijava s istim identifikatorom; drugi ili izostavljen daje isto neutralno odbijanje kao i svako drugo nepodudaranje. Račun koji još nije vezan otvara se kao dosad. Atribut se zasad ne traži u opsegu (`SCOPES` u `server/external/srce-auth/oidc.ts`) jer nije potvrđeno da ga AAI@EduHr izdaje preko OIDC-a; kad se potvrdi, ondje se dodaje njegovo ime. Nevaljan identifikator odbija prijavu. Vezu uklanja samo postupak nad bazom, ne aplikacija.

Baza i dalje drži vlastitu gornju granicu od dva sata (migracija `20261101200000_session_idle.sql`); tracker sesiju samo skraćuje. Odgovor 401 `session_idle_expired` daje `server/http/security/` (`guardIdleSessions`).

## Tko ga zove

Samo `http`.

## Koje podatke dira

Ništa trajno: hash tokena i vrijeme zadnjeg zahtjeva u memoriji procesa. Scope matične ustanove samo izračuna; sprema ga baza kroz prijavu.

## Što izvozi

`index.ts`: `createIdleTracker`, `idleLimitMinutes`, `DEFAULT_SESSION_IDLE_MINUTES`, `SESSION_IDLE_MIN_MINUTES`, `SESSION_IDLE_MAX_MINUTES`, `IDLE_TRACKER_CAPACITY`, `homeScopeFromClaims`, `SCOPED_AFFILIATION_VALUES` i tipove `IdleTracker`, `IdleMinutesFor`, `IdleVerdict`.

## Što ne smije uvoziti

Smije uvoziti samo `domain` (kroz njegov `index.ts`) i `node:`. Ne uvozi `http`, `session`, `database` ni `test-server`. Popis je u [karti servera, §2](../../docs/server-map.md#2-dopušteni-uvozi); provjera je lint `local/area-boundary`.
