# Alati mrežnog inženjera v1

MI-ALATI-SRV `mi-alati-srv`, `Risk: critical`. Nalog vlasnika od 10. 12. 2026. (Ductus#2064, c.7569271017): mrežni inženjer dobiva sigurne, revidirane postupke za dijagnostiku i popravak, a svaka radnja ide u dnevnik. Ugovor je aditivan: dvije nove rute, nijedna postojeća se ne mijenja. Verzija API-ja je 1.259.0.

## 1. Rute

| Ruta                             | Putanja                             | Što radi                                                  |
| -------------------------------- | ----------------------------------- | --------------------------------------------------------- |
| `support.network-tools.get`      | `/api/v1/network-tools`             | katalog alata i trag pokretanja vlastite ustanove (≤ 100) |
| `support.network-tool-runs.post` | `/api/v1/network-tools/{tool}/runs` | jedno pokretanje alata uz potvrdu `{"confirm": true}`     |

Tko smije, odlučuje baza pri svakom pozivu: račun s imenovanjem mrežnog inženjera na snazi u vlastitoj ustanovi (`identity.network_engineer_appointment`, isti uvjet kao u `identity.live_session_rows`) ili potvrđeni administrator te ustanove (DOPUNA Ductus#2064 c.7569305021, Daniel 10. 12.: administrator ustanove ima sve što ima mrežni inženjer). Oba vide samo pokretanja vlastite ustanove i samo ID-jeve. Svi ostali dobivaju 403, bez sesije 401. Rute nisu na operaterskoj putanji `/api/v1/ops`, jer je mrežni inženjer uloga ustanove, a ne račun s popisa operatera poslužitelja.

## 2. Katalog

| Alat                | Vrsta        | Što radi                                                                                                                                                                 | Broj u tragu            |
| ------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| `connection_check`  | dijagnostika | pita svaku bazu poslužitelja (glavna, zapisi, pravni tekstovi) za stanje (`ok`, `unreachable`, `not_configured`) i mjeri trajanje; rok 2,5 s, neodgovor je `unreachable` | broj nedostupnih baza   |
| `cache_clear`       | popravak     | prazni predmemoriju ograničenja neaktivnosti sesija ovog web procesa; sljedeći zahtjev svake sesije ponovno čita postavku                                                | broj ispražnjenih unosa |
| `stuck_job_restart` | popravak     | nedostupan (`available: false`, pokretanje 409, ništa se ne zapisuje)                                                                                                    | —                       |

Nijedan alat ne čita ni ne mijenja rad, predaju, evidenciju ni podatke osobe (C-23).

## 3. Trag

Tablica `identity.network_tool_run` (migracija `20261221820000_network_tools.sql`): jedan redak po pokretanju s ID-em pokretanja, ustanovom, internim ID-em računa, alatom, vremenom početka i završetka, ishodom (`completed`, `failed`) i jednim brojem. Nikad ime, e-pošta ni vrijednost koju je alat pročitao. Redak se mijenja samo jednom, iz nezavršenog u završeni; ništa se ne briše, ni vlasnikom tablice (pgTAP `328-network-tools.sql`).

Redoslijed jednog pokretanja: provjera prava (čitanje traga), `app.network_tool_begin` (zapis početka, granica 20 pokretanja računa u minuti: 429), alat, `app.network_tool_finish` (ishod i broj). Alat nikad ne radi prije zapisa. Alat koji baci iznimku zapisuje se kao `failed` i odgovor je 503. Završeno pokretanje poslužitelj predaje i dnevniku zapisa kao `operator.network_tool_run` (alat, ishod, ustanova, ID računa, ID pokretanja, broj; vrsta računa `network_engineer` ili `institution_admin`), bez čekanja.

Pokretanje koje nikad ne završi (poslužitelj je pao usred alata) ostaje u tragu bez ishoda; sučelje ga prikazuje kao nezavršeno.

## 4. Pretpostavke i poznate granice

- `stuck_job_restart` nema siguran postupak u web procesu: web proces ne pokreće radnika ni red poslova (D-71), a poslovi reda nisu vezani uz ustanovu, pa bi ponovno pokretanje iz jedne ustanove djelovalo na sve. Treba port radnika i odluku vlasnika; do tada je alat u katalogu označen kao nedostupan.
- `cache_clear` prazni predmemoriju samo procesa koji je odgovorio; uz više instanci ostale instance ostaju, a njihovi unosi istječu sami za 60 s. Predmemorija nije vezana uz ustanovu (ključ je hash tokena), pa pražnjenje vrijedi za sve sesije tog procesa; posljedica je samo ponovno čitanje postavke.
- Trag ne nosi stranu ključ na račun, da ne spriječi brisanje računa; nakon brisanja ostaje samo interni ID.
- Administrator ustanove trag čita na ovoj ruti, ali pokretanja nisu u dnevniku radnji `institution.admin-actions.get` (zatvoren popis radnji koji `contracts:breaking` ne dopušta proširiti).
