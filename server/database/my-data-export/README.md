# Moji podaci

`createMyDataExports` (POST-SRV-MOJI-PODACI, migracija 20261224830000) poziva `app.request_my_data_export` sa SHA-256 tokena poveznice koji je napravio web proces (`ZD409` već otvoren izvoz, `ZD429` četvrti zahtjev u 24 sata, `ZD401` bez sesije) i `app.consume_my_data_export` bez sesije, jer pravo nosi sama poveznica (`ZD410` iskorištena, istekla ili nepoznata poveznica).

`consume` dobiva paket iz iste naredbe koja iskoristi poveznicu i predaje ga funkciji `build` unutar iste transakcije: ako paket nije očekivanog oblika (`myDataContentsOf`) ili `build` baci grešku, transakcija se vraća i poveznica ostaje neiskorištena (`unavailable`). Vremena se vraćaju kao `Date.toISOString`.
