# E-pošta i DNS za ductura.org

Stanje 30. 11. 2026. (postavljeno 29. 11. 2026.). Aplikacija danas ne šalje e-poštu; ovaj dokument opisuje samo domenu i sandučić.

## Sandučić

Zoho Mail (EU, besplatni plan), administratorski račun s MFA-om. Pristupni podaci su u vlasnikovom upravitelju lozinki, nikad u repou. Organizacija ima jednog korisnika; ostale adrese su aliasi istog sandučića:

| Adresa                   | Namjena                                               |
| ------------------------ | ----------------------------------------------------- |
| `kontakt@ductura.org`    | glavna adresa (V-0, Srce, FPZG); prima DMARC izvješća |
| `privatnost@ductura.org` | zahtjevi za zaštitu podataka (GDPR)                   |
| `sigurnost@ductura.org`  | prijave sigurnosnih propusta (`security.txt`)         |
| `noreply@ductura.org`    | buduće automatske poruke aplikacije                   |

## DNS

DNS je na Cloudflareu (provjereno javnim upitom 30. 11. 2026.):

- MX: `mx.zoho.eu` (10), `mx2.zoho.eu` (20), `mx3.zoho.eu` (50);
- SPF: `v=spf1 include:zohomail.eu ~all`;
- DKIM: selektor `zmail`;
- DMARC: `v=DMARC1; p=none; rua=mailto:kontakt@ductura.org` (postavljen 29. 11. 2026.);
- Zohov zapis potvrde vlasništva domene;
- `www` trajno (301) preusmjerava na `https://ductura.org/` pravilom Cloudflarea.

## Otvoreno

- **DKIM ključ od 2048 bita** prije prelaska DMARC-a na `quarantine`: novi selektor u Zohu i Cloudflareu (vlasnik).
- **DMARC na `quarantine`** oko 20. 12. 2026., nakon pregleda izvješća, kad SPF i DKIM prolaze za sve legitimne pošiljatelje. Kasnije, po potrebi, `p=reject`.
- **Slanje iz aplikacije** (kod i postupak uključivanja: [posta.md](posta.md)) (`noreply@`): besplatni Zoho plan ne daje SMTP za aplikaciju. Kad aplikacija bude slala poštu (M6.6), uvodi se servis za transakcijsku poštu (s DPA-om), njegovi DKIM zapisi i proširen SPF. To je trošak i traži vlasnikovu odluku.
