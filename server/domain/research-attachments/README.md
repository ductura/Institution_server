# server/domain/research-attachments

Prilozi istraživanja uz rad (SRV-PRILOZI-ISTR; ugovor [docs/contracts/research-attachments-v1.md](../../../docs/contracts/research-attachments-v1.md)): skup podataka, upitnik ili kod na kojem rad počiva. Samo čiste funkcije bez I/O-a.

- **Vrsta datoteke** (`file-type.ts`): vrsta se nikad ne uzima od klijenta. `mediaTypeOfFileName` je izvodi iz nastavka imena (zatvoren popis: CSV, TSV, običan tekst i izvorni kod, JSON, PDF, ZIP, XLSX, ODS, DOCX), a `bytesMatchMediaType` provjerava da bajtovi jesu ta vrsta (tekst je ispravan UTF-8 bez NUL-a i sprema se bez tumačenja, PDF počinje s `%PDF-`, Office, OpenDocument i ZIP su ZIP arhive). HTML, SVG i skripte nisu na popisu. Granice: 10 MiB po datoteci, 50 datoteka i 200 MiB po radu (iste drži baza).
- **Opis** (`description.ts`): `checkResearchAttachmentDescription` obrezuje tekst i prazno neobavezno polje pretvara u `null`; naslov 1 do 300 znakova, 1 do 20 autora, godina 1900 do 2100 ili bez godine („b. g.”), verzija, opis i licencija neobavezni, bez kontrolnih znakova; `includeInSubmission` kaže ide li datoteka uz predaju.
- **Citat** (`citation.ts`): `researchAttachmentCitation` iz opisa izvodi zapis za popis literature i citat u tekstu (autor–godina, APA 7 za podatke i softver): autori, (godina), naslov, (verzija), [vrsta]. Hrvatski ili engleski oblik; riječi bibliografskog oblika su stalnice, ne tekst sučelja.
- **Manifest paketa** (`package-manifest.ts`): `researchAttachmentManifestSha256` je SHA-256 JCS-a (RFC 8785) objekta `{format, submittedAt, attachments}` s datotekama redom upisa, kako ih je baza fiksirala u trenutku zahtjeva za predaju.

Ništa ovdje ne ocjenjuje, ne rangira i ne sankcionira. Uvozi samo [`../forensics`](../forensics/README.md) (JCS) i `node:crypto`.
