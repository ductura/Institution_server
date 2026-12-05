# server/evidence/log-proofs

Dokazi dnevnika evidencije za klijentovu vlastitu provjeru (EVID-KLIJENT-PROVJERA-SRV, Ductus#2063): dokaz uključenosti i dokaz konzistentnosti po RFC 9162 nad stablom D-93 (`server/domain/forensics/evidence-log-merkle.ts`) te javni ključevi potpisa. Rute su `evidence.log-inclusion.get`, `evidence.log-consistency.get` i `evidence.log-keys.get` (API 1.241.0, `server/contracts/routes/evidence-log.ts`).

## Što radi

- `consistency.ts`: `evidenceLogConsistencyProof(leaves, m)` gradi PROOF(m, D[n]) iz RFC 9162 §2.1.4.1, a `verifyEvidenceLogConsistency` ga provjerava po §2.1.4.2. Dokaz od praznog stabla i do stabla iste veličine je prazan. Provjera nikad ne baca: neispravan ulaz je `false`.
- `service.ts`: `createEvidenceLogProofs({ readCheckpoint, readEntries, readKeys, now })`.
  - Kontrolna točka je potpisana bilješka dana koju sprema dnevni posao (`server/evidence/daily-root`, format v2), pod ključem `dailyCheckpointDayKey(dan)` u skupini `evidence-daily-root`. Bez `day` uzima se najnovija od jučer unatrag 8 dana. Dan koji još nije zatvoren nema kontrolnu točku (404 bez čitanja).
  - Zapis mora imati traženi dan i bilješku koja se parsira. Dnevnik pročitan do kraja tog dana mora dati točno veličinu i korijen bilješke. Inače je odgovor `unavailable` i dokaz se ne gradi prema drugom korijenu.
  - Svaki dokaz se provjeri prije nego što izađe.
  - Potpis bilješke provjerava klijent ključem iz `keys()`. Ishodište bilješke na serveru nije konfigurirano.
  - Dokaz uključenosti traži digest potvrde D (64 heksadecimalne znamenke). Odgovara se samo onome tko već ima potvrdu.
  - `firstSize` veći od veličine kontrolne točke je `conflict`.

## Tko ga zove

Samo `http` (`server/http/evidence-log.ts`). Sastavljač čita kontrolnu točku iz pohrane evidencije (`readDayAddressed`) i ključ iz potpisnika procesa. **Čitač dnevnika još ne postoji** (ni posao dnevnog korijena nije sastavljen u workeru), pa uključenost i konzistentnost u procesu servera daju 503 dok mu sastavljač ne preda `readEntries`.

## Koje podatke dira

Ništa ne piše. Čita kontrolne točke kroz port pohrane i unose dnevnika kroz predani čitač.

## Poznate granice

- Svaki zahtjev čita cijeli dnevnik do dana kontrolne točke i računa stablo. Predmemorija i ograničenje veličine dolaze s čitačem dnevnika.
- Ključ kontrolne točke je ključ potpisnika procesa. Ako worker potpisuje drugim ključem, ruta ključeva mora dobiti i njega.
