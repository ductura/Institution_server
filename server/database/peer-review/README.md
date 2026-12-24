# server/database/peer-review

Adapter anonimne recenzije `createPeerReviewStore(withActor)` za svaku radnju pokreće jednu transakciju `withActor`. Koristi funkcije sheme `app` iz migracija `20261219340000` i `20261223860000`.

- Nastavnik koristi `set_peer_review_round_v2`, `peer_review_round_v2`, `allocate_peer_review`, `peer_review_overview_v2`, `peer_review_detail`, `moderate_peer_review` i `withdraw_peer_review`.
- Student koristi `peer_review_tasks_v2`, `peer_review_work`, `peer_review_task_info`, `add_peer_review_v2`, `peer_reviews_received_v2` i `respond_peer_review`.

Klijent nikad ne piše izravno u tablice.

U krugu bez nastavničke provjere adapter čuva izvorni oblik odgovora. Ako se provjera uključi pri otvaranju kruga, trenutačna predaja ima vlastiti identifikator. Baza provjerava taj identifikator pri odluci i ponovnoj predaji. Razlog povrata dostupan je samo recenzentu i nastavniku. Autor rada dobiva isključivo objavljene recenzije i vlastite odgovore.

- **Dodjela:** radi je samo baza. Ovdje se ništa ne dodjeljuje.
- **Odgovori studentu:** grade se polje po polje kroz `server/domain/peer-review`, pa ništa osim ugovorenih polja ne izlazi.
- **ZD409:** zadržava poruku baze (`already_allocated`, `too_few_submissions`, `closed`, `already_reviewed`, `conflict`), a ruta je pretvara u razlog.
- **Pregled nastavnika:** poredak je domenski, po imenu recenzenta, pa autora. Osoba bez imena je pokvaren zapis (503), a ne anonimna osoba.
- **Kalibracija i korisnost (migracija `20261226140000`):** `add_peer_review_calibration_sample`, `peer_review_calibration_overview` (nastavnik), `peer_review_calibration_samples`, `rate_peer_review_calibration`, `peer_review_usefulness_received` (recenzent) i `rate_peer_review_usefulness` (autor). Razine su cijeli brojevi 1 do 5 po ključu rubrike; adapter ih pretvara u objekt i natrag u poredak rubrika kruga, a ponovljen ključ je 422. Nema prosjeka ni zbroja.

Uz `requestKey` (ARH-S9b) uzorak za kalibraciju zove `app.add_peer_review_calibration_sample_with_key`; ponavljanje vraća isti `sampleId`. Pravila ključa: [server/database/README.md](../README.md), „Ključ zahtjeva”.
