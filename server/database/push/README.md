# server/database/push

Portovi Web Pusha (SRV-PUSH, Graditelj, Ductus#2071 c.7627669847; migracija `20261223730000_web_push.sql`).

- `createPushStore(withActor)`: pretplate i prekidači pozivatelja, samo kroz RPC-ove `institution.subscribe_push`, `unsubscribe_push`, `push_preferences` i `set_push_preferences`. Račun i ustanova dolaze isključivo iz sesije (C-23). Odbijanja su ishodi (`ZD401` → `unauthorized`, `ZD422` → `invalid_input`), sve ostalo se baca.
- `createPushQueue(pool)`: red workera preko prijave `ductus_worker`: podsjetnici na rok pretplaćenih računa (`app.worker_push_deadline_reminders`; od `20261225420000` u danima koje je račun sam odabrao u `notifications.reminder_offsets`, „off” nijedan, bez retka zadano `1_3`, kao i popis obavijesti), preuzimanje sljedećih isporuka (`app.worker_claim_push_deliveries`, najviše 100) i zapis odgovora usluge (`app.worker_record_push_delivery`: `sent`, `retry`, `failed`, `gone`). Preuzeti redak nosi samo krajnju točku i javne ključeve pretplate te ID i kategoriju obavijesti, nikad tekst, ime ni rad.
- Preizvozi čista pravila iz `server/domain/push` za HTTP rub i worker (karta servera, §2).
