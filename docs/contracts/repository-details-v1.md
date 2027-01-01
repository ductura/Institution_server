# Ugovor: podaci rada za repozitorij (repository-details-v1)

ED-NOV-02-SRV. Student uz mentorirani završni, diplomski ili doktorski rad sprema podatke koje traži repozitorij: naslove, sažetke i ključne riječi po jezicima, financiranje, izjavu i otvorenost rada. API 1.593.0, aditivno uz `openapi/v1.json`.

## Rute

- `GET /api/v1/works/{documentId}/repository-details` (`work.repository-details.get`): zapis, njegova verzija i što traže pravila fakulteta.
- `PUT /api/v1/works/{documentId}/repository-details` (`work.repository-details.put`): zamjena cijelog zapisa, samo na verziji koju je uređaj zadnju pročitao.
- Odgovori: 200; 401 bez žive sesije; 404 za mentora, administratora, nastavnika, drugog studenta, drugu ustanovu, rad koji nije mentoriran, završeno mentorstvo i nepoznat rad (isti odgovor); 409 `conflict` na PUT-u kad zapis više nije na `expectedVersion` (ništa se ne piše); 422 `invalid_input` za oblik izvan ugovora; 503.

## Zapis

```json
{
  "version": 3,
  "details": {
    "language": "hr",
    "titles": [{ "language": "hr", "text": "Pamćenje pri učenju" }],
    "abstracts": [{ "language": "hr", "text": "Kratak sažetak rada." }],
    "keywords": [{ "language": "hr", "words": ["pamćenje", "učenje"] }],
    "funding": null,
    "statement": null,
    "access": { "kind": "embargo", "until": "2028-02-29", "licence": null }
  },
  "required": [
    {
      "field": "abstracts",
      "languages": ["hr"],
      "min": null,
      "max": 250,
      "unit": "words",
      "recommended": false,
      "text": "Sažetak ima najviše 250 riječi.",
      "source": { "title": "Upute za završni rad", "locator": "str. 4" }
    }
  ]
}
```

- `PUT` tijelo je ravno: `expectedVersion` i svih sedam polja iz `details`. Nepoznato ili izostavljeno polje je 422. Odgovor je isti kao na `GET`.
- `version` je broj prihvaćenih upisa; 0 dok ništa nije spremljeno (tada je `details` prazan zapis). Zapis se smije isprazniti, a verzija tada ne ide unatrag.
- Jezik je `^[a-z]{2,3}$` (ISO 639). U jednom polju najviše pet jezika, svaki jednom.
- Naslov: 1 do 512 znakova u jednom retku. Sažetak: do 5000. Ključna riječ: do 100, po jeziku 1 do 20 (jezik bez riječi se izostavlja). `funding` do 1000, `statement` do 2000. Tekst ne smije biti prazan ni imati kontrolne i dvosmjerne znakove; sprema se u obliku NFC.
- `access`: `null` dok nije odabrano; `open` traži licencu; `embargo` traži stvaran dan `until`, a licenca smije biti `null`. Licence: `cc-by`, `cc-by-sa`, `cc-by-nc`, `cc-by-nc-sa`, `cc-by-nd`, `cc-by-nc-nd`.

## Što traži fakultet

`required` dolazi iz pravila koja rad slijedi (paket Lekte), a nakon predaje iz pravila te predaje. Čitaju se samo potvrđena pravila; bez pravila je popis prazan.

- `languages` je prazan kad pravilo ne imenuje jezik ili kaže „jezik rada”. `min` i `max` su `null` kad granice nema. Znakovi se broje s razmacima.
- `recommended`: fakultet preporučuje, ne traži. `text` je pravilo riječima Lekte, `source` njegov izvor.
- Popis samo obavještava: spremanje se zbog njega nikad ne odbija.

## Paket za repozitorij, druga inačica

`GET /api/v1/works/{documentId}/repository-package/v2` (`work.repository-package-second.get`, API 1.601.0) vraća paket obranjenog rada kao `work.repository-package.get`, uz ove razlike; prva inačica ostaje ista.

- `metadata.language` je odabrani jezik rada. `title`, `subject` i `description` su naslov, ključne riječi i sažetak na tom jeziku. Dok ih nema, naslov i opis dolaze iz odobrene teme (ili naslova rada), a `subject` je prazan. `description` ima do 5000 znakova.
- `details` je cijeli zapis studenta, sa svim jezicima, financiranjem, izjavom i otvorenošću. Zamjenjuje polje `licence`.
- `attachments` je popis priloga predanih uz rad: `attachmentId`, `kind`, `fileName`, `mediaType`, `byteSize`, `sha256`, `title`, `authors`, `license`; najviše 50, bez sadržaja. Sadržaj se čita rutom `work.research-attachment.get`.
- `gaps` navodi samo ono što nedostaje: `abstract`, `keywords` (nema ih na jeziku rada), `language`, `licence` (`access` nije odabran; embargo bez licence nije manjak) i `pdfa`. Dok jezik rada nije odabran, sažetak i ključne riječi na bilo kojem jeziku nisu manjak.
- Odgovori: 200, 401, 404, 409 (prije obrane ili kad zadnji tekst nije predani) i 503. Nakon završetka mentorstva je 404. Prva se inačica tada ponaša kao i dosad.

## Pristup i podaci

- Pristup iz odnosa (C-23): samo student mentoriranog rada dok mentorstvo traje, kao za temu rada (`institution.thesis_work_context`). Upis odnos provjerava još jednom nakon čekanja. Tablica ima forsirani RLS po sesiji.
- Baza: `institution.repository_details`, `app.read_repository_details(text)` i `app.save_repository_details(text, bigint, jsonb)` (migracija `20270101003000_repository_details.sql`); pgTAP `db/main/tests/569-repository-details.sql`.
- Domena: `repositoryRequiredOf` u `server/domain/lekta/repository-required.ts`.
- Zapis nije dio rada, evidencije, predaje ni ocjene.

## Pretpostavke

- Nakon završetka mentorstva zapis ostaje u bazi, a obje rute vraćaju 404.
