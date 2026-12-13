# server/domain/push

Čista pravila Web Pusha (SRV-PUSH). Bez I/O-a i bez novih ovisnosti: samo `node:crypto` (paket `web-push` je MPL-2.0 i zabranjen je). HTTP adapter i radnik koji šalje su zasebni koraci.

- **Prekidač:** `PUSH_ENABLED = false`. Uključuje ga samo vlasnik PR-om, kad su VAPID ključevi u okolini. Dok je isključen, rute odgovaraju 503 `push_disabled`, a `push.status.get` daje `enabled: false`.
- **Kategorije (`kinds.ts`):** zatvoren skup `revision`, `deadline`, `mentor_comment`; `pushCategoryOf` preslikava vrste obavijesti u aplikaciji, sve ostalo nema pusha.
- **Pretplata (`subscription.ts`):** `parsePushSubscription` prima oblik `PushSubscription.toJSON()`. Endpoint mora biti `https:` bez korisničkog imena, lozinke i porta, a domaćin mora biti na popisu pružatelja (`PUSH_SERVICE_HOSTS`, `PUSH_SERVICE_HOST_SUFFIXES`: FCM, Mozilla, Apple, Windows). To je SSRF zaštita jer će radnik slati POST na taj endpoint; IP adrese se odbijaju. `p256dh` mora biti ispravna točka P-256 (65 bajtova), `auth` 16 bajtova, oboje base64url.
- **Šifriranje (`encrypt.ts`):** RFC 8291 s kodiranjem `aes128gcm` (RFC 8188), jedan zapis, najviše 3993 bajta teksta. Test ponavlja primjer iz RFC-a 8291, Dodatak A.
- **VAPID (`vapid.ts`):** RFC 8292. Ključevi su tajne vlasnika u okolini: `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY`, `PUSH_VAPID_SUBJECT`; nikad u repou. Poruke o problemima navode ime varijable, nikad vrijednost, a privatni ključ se ne vidi ni kroz `JSON.stringify`. JWT vrijedi najviše 12 sati.
- **Dostava (`delivery.ts`):** zaglavlja POST-a, ishod prema statusu (`sent`, `gone` = ukloni pretplatu, `retry`, `failed`) i teret.
- **Teret nema osobnih podataka:** samo `{"v":1,"category":...,"notificationId":...}`; tekst na hrvatskom prikazuje service worker iz vlastitog kataloga.

Mobilni push (FCM/APNs izvorno) je kasniji, zaseban korak.
