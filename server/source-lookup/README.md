# server/source-lookup

Modul za dohvat metapodataka prema [Karti servera](../../docs/server-map.md).

## Što radi

Dohvaća jedan DOI iz Crossrefa ili jedan ISBN iz Open Libraryja. Oba kataloga
koriste isti odlazni modul i fiksne HTTPS adrese bez preusmjeravanja (D-232).
Ograničenje je jedan odlazni poziv u sekundi po katalogu i procesu. Rok je
sedam sekundi, uključujući čitanje odgovora.

## Tko ga zove

Ruta Brzog izvora `POST /api/v1/sources/lookup` prima `kind` i `identifier`.
Vraća `source`, s vrijednošću `null` kad u katalogu nema zapisa. Istek
kataloga daje 503 s kodom `timeout`, a ograničenje učestalosti 429 i `Retry-After`.

`POST /api/v1/sources/lookup-url` prima `url` i vraća isto. Poslužitelj adresu
samo čita kao tekst: iz nje uzima DOI (doi.org, DOI u putanji ili u parametru
`doi`/`id`) ili ISBN (`/isbn/…`, `?isbn=`, `vid=ISBN…`). Adresa se nikad ne
otvara i ne šalje katalogu (D-232: provjera proizvoljnog URL-a traži zaseban plan
napada), pa adresa bez DOI-ja i ISBN-a daje 422.

Za lokalni stog `pnpm lokalno` postavi `SOURCE_LOOKUP_CONTACT` na službenu
adresu operatera za zaglavlje User-Agent. Pristup zahtijeva razvojni poslužitelj
s lažnim OIDC-om i aktivnu studentsku sesiju u `demo-fakultet` (D-201, D-232, D-252).

Uz to `citation-check.ts` provjerava postojanje jedne reference i dohvaća
njezine metapodatke za bibliografiju (`GET /api/v1/citations/verify-existence`
i `/enrich`, [ugovor](../../docs/contracts/citation-check-v1.md)); odgovori se
pamte sat vremena, a ograničenje je isto zajedničko.

### Drugi katalog i povlačenje (LIT-PROVJERA-POSTOJANJA-SRV)

`verify` nakon Crossrefa pita OpenAlex (`openalex.ts`, javno, bez ključa, fiksna
HTTPS adresa bez preusmjeravanja, jedan poziv u sekundi po procesu, `OPENALEX_GATE`).
U adresu ide samo DOI, a bez DOI-ja samo naslov reference; nikad tekst rada,
student ni ustanova. OpenAlex dodaje dvoje i nikad ne snizuje presudu:

- `found` za izvor koji Crossref nema (DOI druge agencije, domaći naslov koji
  Crossref ne indeksira): `not-found`, `not-indexed` i `weak` postaju `found`;
- `retraction` (`kind: retracted`, `source: openalex`) kad OpenAlex označi rad
  povučenim (Retraction Watch), a Crossref nema bilješku `updated-by`. Bilješku
  Crossrefa (Retraction Watch preko `updated-by`) čita i pretraga po naslovu, ne
  samo DOI. Kad Crossref već ima povlačenje, OpenAlex se ne pita.

Rezultat po referenci za nastavnika i studenta je isti i bez postotka:
pronađeno (`found`), nije pronađeno (`not-found`; `weak` i `not-indexed` ostaju
iskreni međustupnjevi) i povučeno (`retraction.kind: retracted`). Ako OpenAlex ne
odgovori, vrijedi odgovor Crossrefa i ne pamti se, pa sljedeći poziv pita ponovno.

Hrčak (OAI-PMH) nije spojen: OAI-PMH nema pretragu po naslovu, a zapis izvora ne
nosi Hrčak identifikator; članci Hrčka s DOI-jem su u Crossrefu. Vidi PR, „Otvoreno”.

## Koje podatke dira

Šalje identifikator i kontakt operatera. Predmemorija u memoriji procesa čuva
do 256 ISBN ishoda (pogodak ili izostanak) do 15 minuta.

## Što izvozi

Parser identifikatora, funkciju za stvaranje pružatelja i tipove metapodataka
te ishoda pretrage. Metapodaci se vraćaju kao običan tekst za obrazac.

## Što ne smije uvoziti

Modul nema ovisnosti o drugim područjima poslužitelja.
