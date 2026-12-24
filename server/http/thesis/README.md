# Obrasci fakulteta, suglasnost mentora i stanje nakon predaje (HTTP)

`createThesisRoutesFor` (SRV-MENTOR-2) poslužuje deset ruta iz `server/contracts/routes/thesis.ts`: popis obrazaca fakulteta i objavu nove verzije (`/api/v1/institution/thesis-forms`), postavku fakulteta (`/api/v1/institution/thesis-settings`), stanje obrazaca rada, suglasnost mentora i stanje nakon predaje (`/api/v1/works/{documentId}/thesis-forms`, `/mentor-consent`, `/thesis-stage`). Pristup odlučuje baza; adapter provjerava oblik zahtjeva i greške `ZD401`–`ZD422` pretvara u zatvorene riječi ugovora. Odgovori koriste `Cache-Control: no-store`.

`institution.thesis-forms.post` prima neobvezni `requestKey` (UUID): jedan po pritisku gumba, isti pri ponovnom slanju istog zahtjeva. Isti ključ s istim sadržajem ne upisuje ništa novo, isti ključ s drugim sadržajem je 409; pravo se provjerava prije ključa i ponovno pri ponavljanju. Vrijedi 24 sata, za taj račun i tu radnju.
