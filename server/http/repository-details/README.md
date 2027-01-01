# Podaci za repozitorij (HTTP)

`createRepositoryDetailsRoutesFor` (ED-NOV-02-SRV) poslužuje čitanje i zamjenu zapisa na `/api/v1/works/{documentId}/repository-details` (`server/contracts/routes/repository-details.ts`). Pristup odlučuje baza; adapter provjerava oblik zahtjeva i greške `ZD401`, `ZD404`, `ZD409` i `ZD422` pretvara u zatvorene riječi ugovora. Odgovori koriste `Cache-Control: no-store`.
