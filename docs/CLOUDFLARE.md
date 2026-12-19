# Cloudflare ispred Rendera

Runbook za POGON-CLOUDFLARE-PROXY-SRV (Daniel 18. 12. 2026.): API ide iza Cloudflare proxyja (narančasti oblak, SSL/TLS „Full (strict)”) ispred Render web usluge `ductura-institution-server` ([DEPLOY.md](DEPLOY.md)). Postavke u Cloudflareu i Renderu klikće samo Daniel; agent ih ne mijenja i ne upisuje vrijednosti tajni.

Lanac je: preglednik → Cloudflare → Renderov balanser (privatna mreža `10.0.0.0/8`) → proces. Da ograničenje broja zahtjeva, sesije, zapis prometa i evidencija vide stvarnu adresu klijenta, a ne Cloudflareovu, `TRUSTED_PROXIES` mora uz Renderov balanser sadržavati i Cloudflareove raspone.

## Što radi server

- Unos `cloudflare` u `TRUSTED_PROXIES` zamjenjuje sve objavljene Cloudflareove raspone (IPv4 i IPv6). Snimka je u [server/traffic/cloudflare-ranges.ts](../server/traffic/cloudflare-ranges.ts), s datumom snimke. Unos se piše točno tako, malim slovima i najviše jednom. Rasponi se broje u granicu od 64 unosa, pa uz Cloudflare ostaje mjesta za vlastite skokove.
- Pravilo čitanja `X-Forwarded-For` se ne mijenja ([server/traffic/README.md](../server/traffic/README.md)): zaglavlje se čita samo kad je izravni sugovornik povjerljiv, obilazi se zdesna i prvi nepovjerljiv unos je klijent. Cloudflare na kraj zaglavlja dodaje adresu koja mu se spojila, a Renderov balanser dodaje adresu Cloudflareova ruba. Ono što je klijent sam upisao ostaje lijevo i ne računa se.
- Zahtjev koji zaobiđe Cloudflare i dođe ravno na Render (adresa `*.onrender.com`) i dalje daje stvarnu adresu: Render dodaje adresu koja mu se spojila, a ona nije Cloudflareova.
- Test lanca Cloudflare → Render → aplikacija na stvarnom HTTP serveru je [server/traffic/cloudflare-chain.integration.test.ts](../server/traffic/cloudflare-chain.integration.test.ts) (u `pnpm test`). Pokazuje i da bez unosa `cloudflare` server vidi samo Cloudflareov rub, a ograničenje prijave broji jedan bucket za sve klijente iza istog ruba.

## Redoslijed uključivanja

Redoslijed je važan. Ako se proxy uključi prije varijable, svi klijenti iza istog Cloudflareova ruba dijele jedan bucket ograničenja po IP-u (prijava: 30 u minuti), pa dobivaju 429.

1. **Varijabla prije proxyja.** U Renderu, usluga `ductura-institution-server` → Environment: `TRUSTED_PROXIES` = `10.0.0.0/8, cloudflare`. Ako je raspon Renderova balansera do tada sužen na stvarne izlazne adrese ([STAGING.md](STAGING.md), „Otvoreno”), upiši te adrese umjesto `10.0.0.0/8`. Spremi i pričekaj novi deploy. Neispravna vrijednost zaustavlja pokretanje i u logu je redak koji imenuje varijablu ([OPERATIONS.md](OPERATIONS.md)). Varijabla ne smeta ni dok je oblak sivi. Ako je postavljen `OPERATOR_ALLOWED_NETWORKS`, uz unos `cloudflare` mora biti postavljen i `DUCTURA_EDGE_IP_KEY`, inače se server ne pokreće; operatorske staze tada otvara samo potpisana adresa (niže, „Operatorski popis mreža”).
2. **Domena i certifikat na Renderu, oblak sivi.** U Cloudflare DNS dodaj `CNAME` za domenu API-ja na `<usluga>.onrender.com` s isključenim proxyjem (sivi oblak, „DNS only”). U Renderu → Settings → Custom Domains dodaj istu domenu i pričekaj da Render potvrdi domenu i izda certifikat. Bez toga „Full (strict)” nema valjan certifikat na izvoru i Cloudflare vraća 526.
3. **SSL/TLS.** Cloudflare → SSL/TLS → Overview: „Full (strict)”. Edge Certificates: „Always Use HTTPS” uključeno, „Minimum TLS Version” 1.2.
4. **Strogi ETag.** Caching → Configuration: „Respect Strong ETags” uključeno. Inače Cloudflare pri sažimanju pretvara ETag u slabi (`W/"…"`), a ruta živog dokumenta prihvaća samo točan oblik ETaga koji je poslala, pa bi svaki zahtjev čitao cijelo tijelo.
5. **Cache isključen za `/api/*`.** Caching → Cache Rules → novo pravilo, izraz `starts_with(http.request.uri.path, "/api/")`, akcija „Bypass cache”. Server već šalje `no-store` na osjetljivim odgovorima; pravilo je izričita zaštita da se odgovor jednog korisnika nikad ne posluži drugome.
6. **Proxy.** Tek sada u DNS-u prebaci zapis API-ja na narančasti oblak („Proxied”).
7. **WAF upravljana pravila.** Security → WAF → Managed rules: uključi Cloudflare Managed Ruleset (na planu Free to je „Free Managed Ruleset”, uključen sam). OWASP Core Ruleset (Pro i više) prvo uključi s akcijom „Log” i pregledaj zapise tjedan dana, pa tek onda „Block”. Na `/api/*` nikad ne stavljaj „Managed Challenge” ni „JS Challenge”: API klijenti ne rješavaju izazov.
8. **Rate-limit pravilo na `/api/v1/auth*`.** Security → WAF → Rate limiting rules: izraz `starts_with(http.request.uri.path, "/api/v1/auth")`, brojanje po IP-u, akcija „Block”. Granica mora biti blaža od one u aplikaciji (prijava 30 u minuti po IP-u, `DEFAULT_RATE_LIMITS`), da prvi odgovor bude 429 aplikacije s `Retry-After`, a Cloudflare zaustavlja samo poplavu. Prijedlog: Free (razdoblje 10 s) 20 zahtjeva u 10 s, blokada 10 s; Pro i više 120 zahtjeva u minuti, blokada 1 min. `POST /api/v1/auth/backchannel-logout` zove Srce s poslužitelja; ako se pojavi u zapisima blokada, izuzmi ga iz pravila.
9. **Što ne uključivati za domenu API-ja:** Bot Fight Mode i Browser Integrity Check (ometaju API klijente i poziv Srca), Rocket Loader, Email Obfuscation i Auto Minify (mijenjaju tijelo odgovora).

## Provjera nakon uključivanja

- `curl -sI https://<domena-api>/api/v1/health`: status 200, `server: cloudflare`, zaglavlje `cf-ray` i `cf-cache-status: DYNAMIC` ili `BYPASS` (nikad `HIT`).
- `https://<domena-api>/cdn-cgi/trace` u pregledniku pokazuje redak `ip=`: adresu kojom te vidi Cloudflare. U zapisu `traffic.request` za tvoj zahtjev polje IP-a mora biti ta adresa, a ne adresa iz Cloudflareovih raspona.
- Prijava kroz AAI@EduHr prolazi do kraja (preusmjeravanje na `/api/v1/auth/callback`).
- Ako nešto ne valja: vrati zapis API-ja na sivi oblak. Varijabla s unosom `cloudflare` može ostati.

## Osvježavanje raspona

Cloudflare objavljuje raspone na <https://www.cloudflare.com/ips/> i najavljuje promjene unaprijed. Snimka se osvježava naredbom:

- `pnpm traffic:cloudflare`: samo usporedi snimku s trenutačnim popisom (`https://api.cloudflare.com/client/v4/ips`). Izlaz 0: isto; 1: razlika (ispisani dodani `+` i uklonjeni `-` rasponi); 2: odgovor se ne može upotrijebiti ili dohvat nije uspio.
- `pnpm traffic:cloudflare --write`: kod razlike prepiše `server/traffic/cloudflare-ranges.ts` s današnjim datumom. Promjena ide kroz PR i deploy kao svaka druga.
- Odgovor koji nije točno dva neprazna popisa ispravnih, različitih raspona prave obitelji, najviše 48, odbija se cijeli: ništa se ne reže i ništa se ne piše. Ručna izmjena datoteke ruši test (`cloudflare-refresh.test.ts`).
- Preporuka: pokrenuti jednom mjesečno i nakon svake Cloudflareove najave.

## Preostali rizik

- Adresa klijenta iza unosa `cloudflare` manje je pouzdana od adrese koju potpiše web poslužitelj (`DUCTURA_EDGE_IP_KEY`); to je iznimka od pravila u [STAGING.md](STAGING.md) da `TRUSTED_PROXIES` ne sadrži cijele raspone platforme, po Danielovoj odluci od 18. 12. 2026.

## Operatorski popis mreža

- Popis `OPERATOR_ALLOWED_NETWORKS` ne odlučuje po adresi pročitanoj preko Cloudflareovih raspona. Za operatorske staze (`/api/v1/ops`) vrijedi samo adresa koju je potpisao web poslužitelj (`DUCTURA_EDGE_IP_KEY`), a bez nje `X-Forwarded-For` se obilazi kao da nijedan Cloudflareov raspon nije povjerljiv (i kad je raspon u `TRUSTED_PROXIES` upisan ručno). Ostale staze, ograničenje broja zahtjeva i zapisi i dalje vide adresu koju je javio Cloudflare. Pravilo je `operatorIpOf` u [server/traffic/client-ip.ts](../server/traffic/client-ip.ts); testovi su u [client-ip.test.ts](../server/traffic/client-ip.test.ts) i [server/http/ip-rules.integration.test.ts](../server/http/ip-rules.integration.test.ts).
- Pokretanje se odbija ako `TRUSTED_PROXIES` sadrži `cloudflare`, a `OPERATOR_ALLOWED_NETWORKS` nije prazan, osim kad je postavljen `DUCTURA_EDGE_IP_KEY`: bez ključa bi takav popis zatvorio operatorske staze svima. U logu je redak `startup.refused` koji imenuje te tri varijable, nikad njihove vrijednosti. Provjera je `cloudflareOperatorProblems` u [server/traffic/cloudflare-guard.ts](../server/traffic/cloudflare-guard.ts), test [cloudflare-guard.test.ts](../server/traffic/cloudflare-guard.test.ts).

## Otvoreno za vlasnika

- Operatorski popis mreža (`OPERATOR_ALLOWED_NETWORKS`) iza Cloudflarea: operatorsku stazu otvara samo adresa koju potpiše web poslužitelj; treba li uključiti popis i kako operator dolazi do API-ja, odlučuje Daniel.
- Politika izlaza ustanove (`DUCTURA_RATE_LIMIT_EGRESS_POLICY`) iza Cloudflarea: koliko se oslanjati na adresu koju je javio Cloudflare, odlučuje Daniel (izvan ovog zadatka).
- IP u zapisima (`traffic.request`, evidencija) iza Cloudflarea: koliko se oslanjati na tu adresu, odlučuje Daniel.
- Tajno zaglavlje (Cloudflare Transform Rule) je Danielov korak i nije u ovom zadatku.
