# server/external/lti13

Područje iz [karte servera](../../../docs/server-map.md).

## Što radi

Strana alata u LTI 1.3 (Advantage) za Merlin i Moodle (LTI13-SRV). Bez mreže osim ubrizganog `fetch`, bez baze i bez tajni u kodu.

- `startLaunch` (prijava koju pokreće platforma): traži registraciju po `iss` i `client_id`, provjerava `lti_deployment_id`, dopušta `target_link_uri` samo na izvoru alata, sprema pokušaj (`state`, `nonce`, rok 5 min) i vraća adresu autorizacije platforme (`response_mode=form_post`, `prompt=none`) i vrijednost kolačića vezanja.
- `finishLaunch`: uzima `state` jednokratno (ponovljeni zahtjev pada), traži jednaku vrijednost kolačića vezanja, provjerava potpis RS256 ključem iz JWKS-a registrirane platforme (samo RS256; `none`, HMAC, `jku`, `jwk`, `crit` odbijeni), zatim `iss`, `aud`/`azp`, `exp`/`iat`/`nbf` (starost najviše 10 min), `nonce`, verziju `1.3.0`, `deployment_id` s popisa registracije, tip poruke i `target_link_uri`. Vraća `VerifiedLaunch`.
- Deep Linking: `buildDeepLinkingResponse` potpisuje `LtiDeepLinkingResponse` ključem alata; stavke samo `ltiResourceLink` na izvoru alata.
- AGS: `postScore` šalje ocjenu na `<lineitem>/scores` (raspon, obje oznake napretka izričite, adresa na istom hostu kao `iss`). NRPS: `listMembers` čita popis članova uz `rel=next` na istom hostu (najviše 50 stranica i 5000 članova). Pristupni token: `client_credentials` s potpisanim `client_assertion` (RFC 7523).
- `createPlatformKeySource`: predmemorija JWKS-a (najviše jedno osvježavanje u minuti, vjerodostojan najviše 10 min, tijelo do 256 KiB, https, bez preusmjerenja). `toolJwks` objavljuje samo javne dijelove ključeva alata; privatni ključ ostaje iza `ToolSigner`.

Pretpostavke: **launch nikad ne otvara sesiju** (D-09: studenti se prijavljuju samo kroz AAI@EduHr; C-23: pristup nastaje iz odnosa, ne iz uloge koju platforma tvrdi). `ltiRole` je podatak za prikaz nakon prijave, a token koji tvrdi i nastavnika i studenta je `other`. `platformUserId` je neprozirna vrijednost vezana uz `iss`, nikad ključ računa.

Nije u ovom području (slijedi): HTTP rute i ugovor, tablice (registracije, pokušaji, veza kolegij ↔ kontekst platforme, veza korisnik ↔ `sub`), ključ alata iz tajni (§6: postavljanje na stagingu uz Daniela) i postavka ustanove za registracije.

Testovi: `lti13.test.ts` (lažna platforma s RSA ključevima, negativni slučajevi po provjeri).

## Tko ga zove

Za sada nitko; montira ga `server/http` u sljedećem koraku zadatka.

## Koje podatke dira

Samo ono što platforma šalje u tokenu: `sub` platforme, id kontekstnog kolegija, uloge. Ništa se ne zapisuje u ovom području i ništa se ne piše u zapise (ni token, ni `sub`, ni adrese).

## Što izvozi

Vidi `index.ts`: `startLaunch`, `finishLaunch`, `buildDeepLinkingResponse`, `postScore`, `listMembers`, `requestAccessToken`, `createPlatformKeySource`, `createLocalSigner` (samo testovi i lokalno), `toolJwks`, `assertRegistration`, `Lti13Error` i tipovi.

## Što ne smije uvoziti

Nijedno drugo područje (`docs/server-map.md` §2). `fetch` i pohranu pokušaja daje pozivatelj.
