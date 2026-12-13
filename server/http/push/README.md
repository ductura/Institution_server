# server/http/push

HTTP rub Web Pusha (SRV-PUSH, Graditelj, Ductus#2071 c.7627669847; ugovor `server/contracts/routes/push.ts`).

- `push.status.get` (`GET /api/v1/push`): je li push uključen i javni VAPID ključ (`applicationServerKey`) kojim se preglednik pretplaćuje; dok je isključen `enabled: false` i `null`.
- `push.subscription.put` i `.delete` (`/api/v1/push/subscription`): pretplata preglednika pozivatelja (`PushSubscription.toJSON()`) i njezino povlačenje. Krajnja točka mora biti https adresa poznate usluge (Google, Mozilla, Apple, Microsoft), bez korisnika i porta; ključevi moraju biti točka P-256 i tajna od 16 bajtova. Inače 422. Dok je push isključen, pretplata je 503 `push_disabled`; povlačenje uvijek radi i uvijek je 204, pa ništa ne otkriva čija je krajnja točka.
- `push.preferences.get` i `.put` (`/api/v1/push/preferences`): tri prekidača pozivatelja (`revision`, `deadline`, `mentorComment`); bez spremljenih su sva tri uključena.

Uključeno je samo kad je prekidač `PUSH_ENABLED` (`server/domain/push`) uključen i kad su `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY` i `PUSH_VAPID_SUBJECT` ispravni (`pushConfigOf`). Ključevi su vlasnikove tajne i nikad nisu u repou; privatni ključ nikad ne ide pregledniku, u zapis ni u grešku. Račun dolazi samo iz sesije (C-23); stara ili odjavljena sesija je 401.
