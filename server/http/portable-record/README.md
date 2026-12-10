# server/http/portable-record

HTTP rubovi prenosivih zapisa studenta.

- `index.ts`: `GET /api/v1/student/submissions/{submissionId}/portable-record` (`student.portable-record.get`, SRV-1312): prenosivi zapis vlastite predaje.
- `evidence-export.ts`: `GET /api/v1/student/works/{documentId}/evidence-export` (`student.evidence-export.get`, NF-S-EVID-IZVOZ-SRV; PRODUCT §6 Student 11): evidencija vlastitog rada do zadnje potvrđene revizije, u svakom trenutku i prije predaje. Rub: `Sec-Fetch-Site` samo `same-origin` (403), živa sesija (401), id rada (tuđi, nepoznat i neispravan daju isti 404, C-23; nastavnik rada nije vlasnik i dobiva isti 404). Izvor čita `server/database/evidence-export` pod RLS-om sesije, datoteke gradi i provjerava `server/evidence/evidence-export`, a ovdje se pakiraju u deterministički ZIP (`writeZip`) sa zaglavljem `X-Content-SHA256`. Tekst datoteke `procitaj-me.txt` je iz kataloga (`messagesHr.evidenceExport`).

Izvoz evidencije nije predaja: manifest kaže `submission: false`, a napomena to kaže riječima, uz to da potpisi i otisci pokazuju samo da zapis nije mijenjan od primitka. U izvozu su samo podaci klase evidencije (odsječci s vremenom na minutu, potpisane potvrde v2, ključevi potvrda, studentova objašnjenja na minutu), nikad vrijeme po promjeni ni studentova povijest rada (PRODUCT §5 pravila 4 i 7, §9). Provjera bez mreže: `pnpm evidence:verify --chain <mapa> --public-keys <mapa>/kljucevi-potvrda.json`.
