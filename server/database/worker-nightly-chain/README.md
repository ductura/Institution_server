# server/database/worker-nightly-chain

Čitanja radnika za noćnu provjeru lanca dnevnika pisanja (SRV-DNEVNIK-WORKER-PRAVA; posao `evidence_nightly_chain_check` u `server/evidence/nightly-check`). Nova prava odobrio je vlasnik 13. 12. 2026. (Ductus#2071 c.7665396995).

## Što radi

Nad poolom prijave radnika (član samo `ductus_worker`) zove dvije funkcije samo za čitanje iz migracije `20261223610000_worker_nightly_chain_reads.sql`:

- `listChanged(from, to, after, limit)` → `app.worker_packages_with_segments_between`: paketi domene radnika koji su u prozoru `[from, to)` (najviše dva dana: radnik traži provjeravani dan i dan prije, jer vrijeme potpisa potvrde nije zabilježeno) primili barem jedan odsječak, po ID-u u poretku bajtova (isti poredak koji posao provjerava), najviše 500 po stranici, iza kursora;
- `readSignedChain(id)` → `app.worker_package_signed_chain`: prihvaćeni odsječci jednog paketa redom lanca, uz prvu potpisanu potvrdu svakog (null dok nijedna nije potpisana), glavu paketa, ustanovu (pohrana iz koje se čitaju bajtovi) i provjerenu reviziju 0 (tekst je samo u prvom retku; tekst u nekom drugom retku je `invalid_row`).

`createWorkerChainPartStore` (IP-17) zove tri funkcije iz migracije `20261227930000_chain_part_check.sql` i postojeću `app.worker_record_reconstruction_checkpoint`:

- `app.worker_packages_next_chain_part`: za svaki paket domene sljedeći dio koji treba provjeriti, uz trajanje čekanja, najviše 500 po stranici;
- `app.worker_package_chain_part`: odsječci jednog dijela s potvrdama, odsječkom prije njega i spremljenim tekstom na početku, najviše 10.000 odsječaka ili 32 MiB;
- `app.worker_record_chain_part`: zapis ishoda dijela u `evidence.chain_part_check` (samo dodavanje; `recorded`, `exists` ili `not_found`).

Domena je konfiguracija radnika, nikad polje zahtjeva. Redak drugog oblika, lanac izvan reda ili dvije snimke u jednom čitanju daju `unavailable`, nikad djelomičan odgovor; greška ne nosi tekst upravljača baze. Sadržaj potvrde se ovdje ne prosuđuje: potvrda čiji tekst nije kanonski v2 vraća se kako je spremljena, pa je provjera lanca prijavljuje kao `receipt_malformed` za taj rad, umjesto da čitanje padne za sve radove noći. Kanonska v2 potvrda koja navodi drugi paket od traženog ili drugu domenu od domene radnika vraća se kakva jest, uz polje koje se razlikuje (`receiptMismatch`), pa je provjera lanca prijavljuje kao `receipt_segment_mismatch` za taj rad.

## Tko ga zove

Sastavljač radnika (`server/http/worker-composition.ts`) preko `createNightlyPartReader` iz `server/worker/nightly-chain-check`.

## Koje podatke dira

Ništa izravno: radnik nema prava na tablice `evidence.*`, samo `EXECUTE` na navedene funkcije (vlasnik `ductus_evidence`, `SECURITY DEFINER`, prazan `search_path`). Piše samo kroz njih: zapis o provjerenom dijelu i tekst od kojeg počinje sljedeći dio.
