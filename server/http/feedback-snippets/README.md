# Predlošci povratne informacije (HTTP)

> Zastarjelo (ARH-E7, odluka vlasnika 21. 12. 2026.): za nove unose koristi se banka komentara (`teacher.comment-bank*`, [server/http/comments](../comments/README.md)), koja ima isto neobavezno dijeljenje s kolegijem. Ponašanje je nepromijenjeno i ništa se ne uklanja.

`GET` i `POST /api/v1/teacher/feedback-snippets`, `PUT` i `DELETE /api/v1/teacher/feedback-snippets/{snippetId}` (POST-SRV-PREDLOSCI-KOMENTARA, ugovor `server/contracts/routes/feedback-snippets.ts`). Pozivatelj dolazi iz sesije; tko smije odlučuje baza. Popis i stvaranje bez potvrđene uloge nastavnika su 403; izmjena i brisanje tuđeg, nepostojećeg ili neispravnog id-a su isti 404 (C-23). Tijelo izvan ugovora je 422 prije baze, kolegij na kojem pozivatelj nije nastavnik 422 iz baze, 201. predložak 409; greška baze je 503 bez pojedinosti. Montirano u `server/server.ts`. Testovi: `feedback-snippets.integration.test.ts` i `feedback-snippets.pg.integration.test.ts`.
