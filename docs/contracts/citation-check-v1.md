# Ugovor provjere i obogaćivanja citata, verzija 1

Status: nacrt (SRV-CITAT-PROVJERA). Izvor: Ductus#2071, nalog `wsrvcitat-provjera` (jednakost WEB-LEKTA-PAKET, PR #1941).

## Rute

Dvije nove rute `GET`, uz postojeće `sources.lookup.post` i `sources.search.post`; postojeći ugovori se ne mijenjaju (API 1.295.0).

- `citations.verify-existence.get`, `/api/v1/citations/verify-existence`: postoji li referenca u Crossrefu.
- `citations.enrich.get`, `/api/v1/citations/enrich`: metapodaci reference za bibliografiju.

Upit (oba): `doi`, `title`, `authors`, `year` (4 znamenke), `container`; potreban je barem `doi` ili `title`; nepoznat ili ponovljen ključ je 422. Dozvoljeni su samo ti podaci jedne reference, nikad tekst rada ni podaci o osobi.

## Odgovori (oblik iz Lekte)

`verify-existence`: `{ verdict: found|weak|not-found|not-indexed, score?, matchedTitle?, doiResolved?, retraction? }` kao `ExistenceResult` u `citations/verify-existence.ts`. Stanje `unchecked` iz Lekte na poslužitelju je greška 503 (nepoznato nije dokaz da izvor ne postoji). DOI: 200 daje `found` (uz oznaku povlačenja iz `updated-by`, ako je ima), 404 daje `not-found`. Bez DOI-ja: bibliografski upit, pragovi 0,80 (`found`) i 0,60 (`weak`); izvor koji izgleda domaći, a nije nađen, je `not-indexed`. Nikad „izmišljeno”.

`enrich`: `{ candidate: { provider: "crossref", score, fields: {authors, title, year, container, doi}, provenance: {url, label} } | null }`, kao `BibliographyEnrichmentCandidate` bez `id` (klijent zna svoj redak). `score` je 1 za točan DOI, inače sličnost naslova. `candidate: null` kad nema kandidata.

## Pristup i granice

Isti uvjeti kao `sources.lookup.post` (D-201, D-232, D-252): prijavljena sesija, uloga student u `demo-fakultet`, razvojni poslužitelj s lažnim OIDC-om i postavljen `SOURCE_LOOKUP_CONTACT`. Nastavnik i druga ustanova: 403; izvan razvoja: 503 `unavailable` bez odlaznog poziva. Greške: 401, 403, 422 `invalid_input`, 429 `too_many_requests` (`Retry-After`), 503 `unavailable`, 503 `timeout`.

Crossref (javno, bez ključa): fiksna HTTPS adresa `api.crossref.org`, bez preusmjeravanja, rok 7 s, odgovor najviše 1 MiB, jedan odlazni poziv u sekundi po procesu (zajednička granica sa slobodnom pretragom i DOI dohvatom). Predmemorija u memoriji procesa: do 512 ishoda po ruti, 1 sat, i „nije nađeno”; greške se ne pamte. Pogodak iz predmemorije ne troši odlazni poziv.

## Otvoreno

Rad u pilotu i s drugim ustanovama čeka pravno mišljenje i DPIA (OC-2); proxy za doi.org nije potreban jer Crossref `works/<doi>` razrješava DOI.

## Drugi katalog: OpenAlex (LIT-PROVJERA-POSTOJANJA-SRV)

Oblik odgovora se ne mijenja. Kad Crossref ne nađe referencu (`not-found`, `not-indexed`, `weak`), poslužitelj pita OpenAlex po DOI-ju, a bez njega po naslovu (isti prag 0,80); pogodak daje `found`. `retraction` (`retracted`, `source: "openalex"`, `noticeDoi` i `date` prazni) dolazi i kad OpenAlex označi rad povučenim (Retraction Watch), a Crossref nema bilješku; pretraga po naslovu čita i `updated-by` najboljeg kandidata. U OpenAlex ide samo DOI ili naslov. Ako OpenAlex ne odgovori, vrijedi Crossref i odgovor se ne pamti. Bez postotka u prikazu; nastavnik i student vide isto.
