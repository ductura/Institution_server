# network-tools

Alati mrežnog inženjera (MI-ALATI-SRV, Ductus#2064): `GET /api/v1/network-tools` (katalog alata i trag pokretanja vlastite ustanove) i `POST /api/v1/network-tools/{tool}/runs` (jedno pokretanje uz potvrdu `{"confirm": true}`). Tko smije, odlučuje baza (`server/database/network-tools`: imenovanje mrežnog inženjera na snazi ili potvrđeni administrator ustanove). Svako pokretanje se zapisuje u bazu prije nego alat radi i završava ishodom, a završeno pokretanje ide i u zapis `operator.network_tool_run`.

- `connection_check`: stanje svake baze poslužitelja (glavna, zapisi, pravni tekstovi) i trajanje provjere; provjera koja ne odgovori u roku je „unreachable”.
- `cache_clear`: prazni predmemoriju ograničenja neaktivnosti sesija ovog web procesa; sljedeći zahtjev svake sesije ponovno čita vrijednost.
- `stuck_job_restart`: u katalogu kao nedostupan (409). Web proces ne pokreće radnika ni red poslova (D-71); siguran postupak traži port radnika i odluku vlasnika.

Alati ne čitaju ni ne mijenjaju rad, predaju, evidenciju ni osobu. Montira ih `server/server.ts`.
