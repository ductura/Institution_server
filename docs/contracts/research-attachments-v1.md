# Ugovor: prilozi istraživanja (research-attachments-v1)

SRV-PRILOZI-ISTR (Ductus#2071, Graditelj c.7627669847). Prilozi istraživanja uz rad: skup podataka, upitnik ili kod na kojem rad počiva, s opisom, zapisom za popis literature i uključivanjem u paket predaje. API 1.298.0, aditivno uz `openapi/v1.json`. Migracija `20261222230000_research_attachment.sql`.

## Rute

| Operacija                           | Ruta                                                                                       | Tko                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------- |
| `student.research-attachments.post` | `POST /api/v1/student/assignments/{assignmentId}/research-attachments`                     | student rada              |
| `student.research-attachments.get`  | `GET /api/v1/student/assignments/{assignmentId}/research-attachments`                      | student rada              |
| `student.research-attachment.put`   | `PUT /api/v1/student/research-attachments/{attachmentId}`                                  | student rada              |
| `work.research-attachment.get`      | `GET /api/v1/research-attachments/{attachmentId}`                                          | student rada ili čitatelj |
| `teacher.research-attachments.get`  | `GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/research-attachments` | čitatelj rada             |

Čitatelj rada je nastavnik ili suradnik kolegija, nastavnik seminarske grupe ili mentor (`institution.work_source_access`). Pristup nastaje samo iz odnosa (C-23): tuđi, nepoznat ili neispravan id, zadatak ili student su isti 404. Bez sesije 401.

## Prijenos

Tijelo `POST`: `kind` (`dataset`, `questionnaire`, `code`), `fileName`, `contentBase64` (standardni Base64, do 10 MiB) i polja opisa. Polja opisa su u tijelu zahtjeva na vrhu (generirani validatori ne primaju polje unutar ugnježđenog objekta zahtjeva), a u odgovoru u objektu `description`:

- `title` (1 do 300 znakova), `authors` (1 do 20, svaki 1 do 200; npr. „Horvat, A.”), `year` (1900 do 2100 ili `null` za „b. g.”);
- `versionLabel` (do 50), `description` (do 2000, jedan redak), `license` (do 100), svaki ili `null`;
- `includeInSubmission`: ide li datoteka uz predaju.

Tekst se obrezuje; prazno neobavezno polje postaje `null`; kontrolni znakovi se odbijaju (422).

Vrstu datoteke poslužitelj izvodi iz nastavka imena, nikad od klijenta: `.csv`, `.tsv`, `.txt`, `.md`, izvorni kod (`.py`, `.r`, `.do`, `.sps`, `.sql`) kao `text/plain`, `.json`, `.pdf`, `.zip`, `.xlsx`, `.ods`, `.docx`. Bajtovi moraju biti ta vrsta (tekst ispravan UTF-8 bez NUL-a, sprema se bez tumačenja, a `.json` mora biti i jedan valjan JSON tekst; PDF `%PDF-`, a ZIP i uredski formati cijeli paket svoje vrste); inače 422. Paket koji raspakiran prelazi granice (10 000 stavki, 512 MiB, omjer 200) je 413 `body_too_large`. HTML, SVG i skripte za preglednik nisu na popisu. Granice: 50 datoteka i 200 MiB po radu (422 iznad).

Isti bajtovi u istom radu vraćaju postojeći prilog (`created: false`) bez promjene opisa. Datoteka se nikad ne mijenja ni ne briše.

## Opis i verzije

`PUT` bilježi sljedeću verziju opisa: `expectedVersion` i polja opisa. Verzija koja nije najnovija je 409 `conflict`. Starije verzije ostaju zapisane.

## Citat

Svaki prilog u odgovoru nosi `citation` iz najnovijeg opisa (autor–godina, APA 7 za podatke i softver):

- `reference`: `Horvat, A. i Babić, D. (2026). Naslov (verzija 1.0) [Skup podataka].`
- `inText`: `(Horvat i Babić, 2026)`; tri i više autora `(Horvat i sur., 2026)`; bez godine `b. g.`.

Vrsta u zagradi: [Skup podataka], [Upitnik], [Softver].

## Paket predaje

Odgovor obje `GET` rute s popisom nosi `submission`:

- `state`: `none` (nema živog zahtjeva ni predaje), `pending` (zahtjev zabilježen, predaja upisana ili još ne, potvrda u izradi), `confirmed` (potpisana potvrda);
- `submittedAt`: vrijeme zahtjeva za predaju ili `null`;
- `attachments`: datoteke čija najnovija verzija opisa kaže „uključeno”, s tom verzijom i citatom, redom upisa (dok je zahtjev živ, nijedna verzija se ne može dodati; zapis koji je držao dokument prije zahtjeva pripada paketu);
- `manifestSha256`: SHA-256 (mala heksadecimalna slova) JCS-a (RFC 8785) objekta `{format: "ductura-research-attachments-v1", submittedAt, attachments: [{attachmentId, authors, byteSize, fileName, kind, license, mediaType, sha256, title, version, versionLabel, year}]}`, ili `null` bez predaje.

Od klika na predaju (zahtjev zabilježen, i prije nego što je predaja upisana) dok je zahtjev živ (nije povučen, vraćen na doradu ni zamijenjen novim pokušajem; `evidence.request_live`), ništa se ne dodaje i ne opisuje: 409 `already_submitted`; prije upisa predaje paket je `pending` u vremenu klika. Zapis priloga i zahtjev za predaju istog rada su serijalizirani na dokumentu rada (zapis drži dokument FOR SHARE, zahtjev ga uzima FOR UPDATE), pa se paket predaje ne mijenja nakon prvog čitanja. Nakon povlačenja student opet mijenja priloge, a sljedeća predaja uzima stanje u trenutku svog zahtjeva. Čitatelj paket vidi tek kad je predaja potvrđena (F-10); prije toga `state` je `none`.

## Granice

- Paket predaje ovdje je popis i manifest priloga uz živu predaju. U potpisani izvoz predaje (`student.submission-package.get`, `server/downloads/submission-package`) prilozi zasad ne ulaze: to je promjena formata kritičnog izvoza izvan ove trake i ide zasebnim zadatkom.
- Prilog se ne veže na zapis u `institution.work_source` (izvor tipa „book/article/chapter/web”, shema v2): klijent citat iz odgovora prikazuje uz popis literature. Novi tip izvora mijenjao bi shemu dokumenta.
- Citat je uvijek na hrvatskom; engleski oblik postoji u domeni, ali ruta još ne čita jezik rada.
- Čitanje priloga ne upisuje se u dnevnik pristupa, kao ni čitanje privitaka rada.

## Pravila proizvoda

Prilozi se ne ocjenjuju, ne rangiraju i ne uspoređuju; ništa ovdje ne daje oznaku o studentu. Samo izmišljeni podaci u testovima i primjerima.
