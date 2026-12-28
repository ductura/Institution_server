# Paket za repozitorij: što se čita

`createRepositoryPackageReader` (NF-S-REPOZITORIJ-SRV) čita u jednoj transakciji studenta vlasnika sve od čega se slaže paket obranjenog rada: rad i zadatak (vlasnik se provjerava s `app.work_document_in_assignment`), fazu rada, temu, povjerenstvo i spremljeni tekst predane verzije, sve kroz postojeće RPC-e. Ništa ne piše i nema novog RPC-a ni tablice. Rad koji nije student vlasnik, tuđi rad i rad koji nije završni ili diplomski čitaju se jednako kao nepostojeći (C-23); prije obrane je `not_defended`.

Stil navoda (DAN-1678) je stil predaje čiji se tekst ispisuje, i nakon što ustanova promijeni postavku. Predaja bez stila je greška, dakle 503, nikad zamjenski stil.

Predaja pod inačicom ispisa koju ovaj kod ne zna (DAN-1684) također je greška, dakle 503. Provjera je ista kao u `../work-export` (`requireKnownPrintVersion`).
