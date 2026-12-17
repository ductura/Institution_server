# Pravila rada (HTTP)

`GET` i `PUT /api/v1/student/assignments/{assignmentId}/work-rules` (SRV-PRAVILA-FAKULTETA, ugovor `server/contracts/routes/work-rules.ts`). Pozivatelj dolazi iz sesije, zadatak iz putanje; tko smije čitati i pisati odlučuje baza (student rada). Neispravan, tuđ ili nepoznat id je isti 404 (C-23). Tijelo izvan ugovora, način s profilom koji ne prima ili profil izvan Lekta kataloga je 422 prije baze; greška baze je 503 bez pojedinosti. Montirano u `server/server.ts`. Testovi: `work-rules.integration.test.ts`.
