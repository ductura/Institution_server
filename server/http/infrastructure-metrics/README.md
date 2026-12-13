# infrastructure-metrics

Prikaz infrastrukture (SRV-INFRA-METRIKE, Ductus#2064), samo za čitanje, iza dopuštenja „infrastruktura” (SRV-DOPUSTENJE-INFRA; nije uloga).

- `GET /api/v1/infrastructure/metrics[?range=5m|15m|1h]` (zadano `15m`): broj poslužitelja koji javljaju (danas uvijek onaj koji odgovara), jezgre, opterećenje, memorija i vrijeme rada domaćina, kvota i ograničenje kontejnera (cgroup v2), vrijeme rada i rezidentna memorija procesa, stanje veza (glavna baza, baza zapisa, pravna baza, pohrana, potpisivanje, red poslova) i vremenski niz raspona (točka svakih 15 s, najstarija prva).

Provjera nositelja je ista kao za `GET /api/v1/infrastructure/permission` (`app.my_infrastructure_permission()`): račun bez dodjele na snazi dobiva 403, bez sesije 401, čitanje s druge stranice 403, drugi parametar ili raspon 422. Odgovor nosi samo brojeve i zatvorene riječi, nikad ime domaćina, adresu, korisnika, tajnu ni tekst greške.

- Brojeve daje uzorkivač procesa iz `server/metrics` (`host-reading.ts` čita `/proc` i `/sys/fs/cgroup`, `host-sampler.ts` drži zadnji sat u memoriji). Broj koji se ne može pročitati je `null`; proces koji se ponovno pokrene počinje prazan niz.
- Stanje veza (`connections.ts`): baze iz `health()` registra, pohrana i potpisivanje iz provjere spremnosti; red poslova otvara samo worker, pa je `nije_provjereno`. Jedno čitanje vrijedi 5 s za sve pozivatelje, izvor koji ne odgovori u 2,5 s je `nedostupno`.

- Proširenje (SRV-INFRA-METRIKE-PROSIRENJE, API 1.341.0; Design Studio 11. 12. 2026., plan OPERATER-EKRANI.md §3.1): domaćin i svaka točka niza nose zauzeće diska (`diskTotalBytes`, `diskUsedBytes`; `statfs` korijenskog datotečnog sustava, zauzeto kao u `df`) i mrežni promet (`networkReceivedBytesPerSecond`, `networkSentBytesPerSecond`; brojači iz `/proc/net/dev` bez sučelja `lo`, razlika prema prethodnom uzorku). Polje `servers` daje mjere svakog poslužitelja pod neutralnom oznakom `ordinal` (redni broj od 1), nikad ime, adresu ni host; danas jedan unos, proces koji odgovara. Sva nova polja su u ugovoru neobavezna (aditivna promjena), a poslužitelj ih uvijek šalje; prva brzina nakon pokretanja je `null`.

Montira je `server/server.ts`, koji pokreće i uzorkivač.
