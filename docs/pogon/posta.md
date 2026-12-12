# Transakcijska pošta aplikacije

Stanje 12. 12. 2026. Aplikacija danas ne šalje e-poštu. Ovaj dokument opisuje što je u kodu (POG-EMAIL-TRANSAKCIJSKI) i što prije uključivanja radi vlasnik. DNS i sandučić su u [eposta-dns.md](eposta-dns.md).

## Što je u kodu

Područje `server/external/email` ima samo sučelje i lažni prijenosnik:

- pošiljatelj je uvijek `noreply@ductura.org` (`EMAIL_SENDER`), poziv ga ne može promijeniti;
- ključ pružatelja je samo u varijabli okoline `EMAIL_API_KEY`; nikad u repou, zapisima ni odgovorima;
- slanje je **isključeno** dok varijabla nije postavljena i dok nije predana tvornica prijenosnika pružatelja: servis vraća `EMAIL_DISABLED` i ništa ne izlazi iz servera. Druge sklopke nema;
- poruka ima jednu adresu primatelja, naslov bez prijeloma retka i tekst do 100 000 znakova; inače se odbija prije prijenosnika;
- testovi koriste `createFakeEmailTransport` (poruke ostaju u memoriji) i izmišljene adrese (`.invalid`).

Nijedna HTTP ruta ne šalje poštu, a servis još nije spojen ni na jedan tok aplikacije.

## Što radi vlasnik prije uključivanja

1. Odabir pružatelja transakcijske pošte u EU-u, s ugovorom o obradi podataka (DPA), i račun. Pružatelja kod ne bira.
2. DNS na Cloudflareu: DKIM zapisi pružatelja i proširen SPF za `ductura.org`; zatim provjera DMARC-a ([eposta-dns.md](eposta-dns.md), „Otvoreno”).
3. API ključ u okolinu poslužitelja kao `EMAIL_API_KEY`.
4. Odluka o trošku (besplatni Zoho plan ne daje SMTP za aplikaciju).

## Što tada radi sljedeći zadatak

Napisati prijenosnik pružatelja (`EmailTransport`, jedna funkcija `send`, licenca ovisnosti dopustiva), predati ga kao tvornicu u `createEmailServiceFromEnv` pri sastavljanju servera i spojiti servis s prvim tokom koji šalje poštu. Prijenosnik vraća samo `rejected` ili `unavailable`, nikad tekst pružatelja, jer on može nositi adresu.
