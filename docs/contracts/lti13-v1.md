# Alat LTI 1.3 za Merlin i Moodle v1

Zadatak: LTI13-SRV `lti13-srv` (Ductus#2077; Daniel 18. 12. 2026. „Može da”, analiza sličnih aplikacija, uzor Thesisfic i FeedbackFruits). Status: **aditivno, unatrag kompatibilno** (API 1.404.0, migracija `20261226260000`). Rizik: **kritično** (prijava, sesije, ovlasti).

## Zašto

Danas Ductura s Merlinom radi samo kroz ZIP paket (WEB-2166, SRV-1109/1110). LTI 1.3 Advantage omogućuje da nastavnik doda zadatak Ducture u kolegij na Merlinu ili Moodleu (Deep Linking), da student iz kolegija stigne ravno do zadatka (launch), da nastavnik nakon potvrde pošalje ocjenu u imenik ocjena platforme (AGS) i da vidi popis članova kolegija platforme (NRPS).

## Postojeći mehanizmi

Prije rada provjereno je što postoji: u kodu i redu nema LTI-ja; jedino `server/database/merlin-packages` (ZIP paket) i ISVU izvoz ocjena (`isvu-v1.md`, nastavnikova potvrda, bez spremanja ocjene). Protokolna jezgra (`server/external/lti13`) nastala je u prvom koraku ovog PR-a; ovaj dokument opisuje drugi korak: tablice, rute i montiranje.

## Načela

- **Launch nikad ne otvara sesiju** (D-09). Provjereni launch samo kaže „ovaj kontekst platforme traži ovaj resurs”. Osoba se i dalje prijavljuje isključivo kroz AAI@EduHr; tek tada se launch preuzima (`lti.launch-claim.post`) i tek tada se korisnik platforme veže uz račun.
- **Pristup iz odnosa, ne iz uloge** (C-23). Uloga koju platforma tvrdi (`ltiRole`) samo je podatak za prikaz. Poveznicu, Deep Linking, ocjenu i popis smije samo nastavnik zadatka po odnosu u Ducturi (`institution.require_course_assignment_teacher`). Slanje ocjene uz to traži isti odnos kao čitanje studentova rada, a za rad u timu zajedničkog dokumenta tima; inače 404 `not_found`. Odnos se utvrđuje u trenutku upisa. Token koji tvrdi i nastavnika i studenta je `other`.
- **Ductura ne čuva ocjenu** (PG-10). Prije slanja, u vlastitoj transakciji, zapisuje se pokušaj za svaku platformu (tko šalje čiju ocjenu, kojoj platformi, kada), a nakon slanja njegov ishod: `sent`, `refused` ili `unknown` (platforma nije odgovorila na vrijeme pa je možda primila). Dok platforma odgovara, nijedna transakcija nije otvorena. Odbije li ili ne odgovori ijedna platforma, odgovor je 503, a platforme koje su primile ocjenu zadržavaju je; ponovno slanje je zamjenjuje (neovisni pregled #1811, točke 1 i 2).
- **Ocjena samo uz potvrdu.** Tijelo zahtjeva mora imati `confirmed: true`; šalje se kao `Completed` i `FullyGraded`.
- **Bez AI postotka i bez detektora.** Nijedan broj osim ocjene koju je nastavnik upisao.
- **Tajne samo u okolini poslužitelja** (§6). Registracije platformi i ključ alata nisu reci u bazi.
- U bazu idu samo sažetci SHA-256 stanja i ručke, nikad vrijednosti. Token, `login_hint`, `sub` ni adresa platforme nikad ne ulaze u zapise (samo zatvoreni kodovi).

## Tok

1. Platforma pokreće prijavu: `GET` ili `POST /api/v1/lti/initiation` (`iss`, `login_hint`, `target_link_uri`, po želji `client_id`, `lti_deployment_id`, `lti_message_hint`). Registracija se traži u konfiguraciji, `target_link_uri` mora biti na izvoru alata. Sprema se jednokratni pokušaj (5 min) i postavlja kolačić vezanja `__Secure-ductura-lti-state` (`SameSite=None`, samo za `/api/v1/lti/launch`); odgovor je 303 na adresu autorizacije platforme.
2. Platforma šalje `id_token` i `state` (`form_post`) na `POST /api/v1/lti/launch`. Stanje se uzima jednom i mora odgovarati kolačiću vezanja; token se provjerava (RS256 iz JWKS-a platforme, `iss`, `aud`/`azp`, vrijeme, `nonce`, verzija 1.3.0, postava, tip poruke, cilj). Deep Linking zahtjev mora prihvaćati `ltiResourceLink`. Ono što je token rekao sprema se iza jednokratne ručke (kolačić `__Host-ductura-lti-launch`, 10 min), a preglednik ide na `/aplikacija/lti`.
3. Stranica `/aplikacija/lti` (WEB, zaseban zadatak) poziva `POST /api/v1/lti/launch/claim`. Bez sesije odgovor je 401 i stranica šalje osobu na prijavu AAI@EduHr (`returnTo=/aplikacija/lti`). Nakon prijave launch se preuzima: račun preuzima launch svoje ustanove; poslužitelj u istoj transakciji provjerava da registracija pripada ustanovi računa (inače 404 i povrat). Launch preuzima samo račun čiji je AAI@EduHr identitet (`hrEduPersonUniqueID`, bez obzira na velika i mala slova) jednak onome koji id token navodi u tvrdnji koju imenuje registracija (`aaiIdentityClaim`); inače, i kad token ne navodi nijedan, odgovor je 409 i ništa se ne preuzima ni ne veže.
4. Nastavnik: `lti.resource-link.post` veže poveznicu resursa uz svoj zadatak; `lti.deep-link.post` daje potpisani `LtiDeepLinkingResponse` (jedna stavka `ltiResourceLink` s retkom ocjene, maksimum 100) koji stranica šalje platformi kao polje `JWT`; `lti.scores.post` šalje potvrđenu ocjenu; `lti.members.get` čita popis članova.

Iznimka provjere izvora: platformine dvije objave (`POST /api/v1/lti/initiation`, `POST /api/v1/lti/launch`) dolaze s druge stranice po specifikaciji, pa ih korak provjere izvora propušta po imenu (`LTI_PLATFORM_ROUTES`, kao `ADDIN_ROUTES`). Nijedna ne čita kolačić sesije; dokaz su potpisani token, jednokratno stanje i kolačić vezanja (`mutation-request-lti.test.ts`).

## Rute

| ID                       | Metoda i putanja                                     | Pristup        |
| ------------------------ | ---------------------------------------------------- | -------------- |
| `lti.initiation.get`     | `GET /api/v1/lti/initiation`                         | anyone         |
| `lti.initiation.post`    | `POST /api/v1/lti/initiation`                        | anyone         |
| `lti.launch.post`        | `POST /api/v1/lti/launch`                            | anyone         |
| `lti.jwks.get`           | `GET /api/v1/lti/jwks`                               | anyone         |
| `lti.launch-claim.post`  | `POST /api/v1/lti/launch/claim`                      | signed_in      |
| `lti.resource-link.post` | `POST /api/v1/lti/launches/{launchId}/resource-link` | course_teacher |
| `lti.deep-link.post`     | `POST /api/v1/lti/launches/{launchId}/deep-link`     | course_teacher |
| `lti.scores.post`        | `POST /api/v1/lti/assignments/{assignmentId}/scores` | course_teacher |
| `lti.members.get`        | `GET /api/v1/lti/assignments/{assignmentId}/members` | course_teacher |

Oblici zahtjeva i odgovora su u `server/contracts/routes/lti13.ts`; vektori u `server/contracts/vectors/lti.*.json`. Bez konfiguracije svaka ruta odgovara 503.

## Baza (`20261226260000_lti13_tool.sql`)

- `institution.lti_launch`: pokušaj, zatim provjereni token, zatim preuzimanje; samo naprijed, briše se nakon jednog dana. Ustanova se upisuje tek pri preuzimanju (U1: nijedna funkcija ne prima ustanovu od pozivatelja).
- `institution.lti_account_link`: korisnik platforme (uz `iss`) ↔ račun, jedan prema jednom; nastaje samo kad token navodi AAI@EduHr identitet tog računa; nikad se ne mijenja.
- `institution.lti_resource_link`: poveznica resursa ↔ zadatak, s retkom ocjene i popisom; prepisuje je samo nastavnik i starog zadatka.
- `audit.lti_score_event`: jedan redak po platformi, zapisan prije slanja; mijenja se samo jednom, ishod iz `pending` u konačni; nikad se ne briše; bez ocjene. Retke jednog slanja veže `attempt_id`, oznaka prvog od njih (migracija `20261227392900`).

Sve tablice imaju prisilni RLS i samo vlasnikovu politiku; aplikacija samo kroz deset funkcija `app.lti_*`. Matrica: `db/main/tests/422-lti13-tool.sql`, retci u 002, 030, 032 i 080.

Slanje ocjene prima neobavezan `requestKey` (ARH-S9b, test `483-request-key-lti-scores.sql`). Ključ se uzima u istoj transakciji koja upisuje retke `pending`, prije slanja, pa poslužitelj pod jednim ključem nikad ne šalje dvaput. Ponovljen ključ odgovara 200 s istim brojem samo kad su svi retci tog slanja `sent`; inače, i dok prvi zahtjev još šalje, odgovor je 503. Uz ključ 503 znači „ishod nije potvrđen”: neka platforma možda već ima ocjenu. Web to kaže nastavniku prije novog pokušaja, a novi pokušaj traži nov ključ. Isti ključ s drugim sadržajem je 409. Ako poslužitelj padne između slanja i upisa ishoda, redak ostaje `pending` i ponavljanje daje 503.

## Konfiguracija (tajne, §6)

- `DUCTURA_LTI13_PLATFORMS`: JSON popis registracija, svaka točno `{institution, issuer, clientId, authorizationEndpoint, jwksUri, tokenEndpoint, deploymentIds, aaiIdentityClaim}`; `institution` je slug ustanove, `aaiIdentityClaim` tvrdnja id tokena koja nosi AAI@EduHr identitet osobe: `lis_person_sourcedid` (`…/claim/lis` → `person_sourcedid`) ili `ext_user_username` (`…/claim/ext` → `user_username`, korisničko ime Moodlea koji prijavljuje kroz AAI@EduHr).
- `DUCTURA_LTI13_TOOL_KEY`: privatni RSA ključ alata (PKCS#8 PEM, barem 2048 bita).
- `DUCTURA_LTI13_TOOL_KEY_ID`: `kid` u objavljenom skupu ključeva.

Sve tri ili nijedna; djelomična ili neispravna konfiguracija zaustavlja pokretanje i imenuje samo varijable. Postavljanje na staging ide uz Daniela.

## Poznate granice

- Kolačić vezanja treba `SameSite=None`. Kad platforma otvara alat u okviru (iframe), preglednici koji blokiraju kolačiće treće strane ne šalju ga, pa launch pada s 400. Pilot otvara alat u novom prozoru; LTI Platform Storage je zaseban zadatak.
- Ocjena je cijeli broj od 0 do 1000 (generirani validator ne sužava `number`).
- Pri neuspjehu prijave ili launcha prikazuje se zajednička stranica neuspjele prijave (`failureHtml`), bez pojedinosti.
- Administracija registracija kroz sučelje ustanove nije u ovom koraku (konfiguracija u okolini).
