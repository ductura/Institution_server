# Osobna kopija izgleda

`GET /api/v1/profile/appearance` vraća zadnju kopiju vlasnika prijavljene sesije. Bez spremljene kopije rezultat je `{"revision":0,"data":""}`. Ista osoba čita svoju kopiju u svakoj ulozi. Odgovor ne određuje ovlasti, zaključavanja ustanove ni sadržaj predanog rada.

`PUT` prima pročitani broj revizije i niz `data` s JSON objektom verzije 1, najviše 512 KiB u UTF-8. Ograničenje cijelog HTTP tijela je 1 MiB. Vrijednost iz stare revizije ne prepisuje noviju, vraća se 409 i klijent ponovno čita stanje. Uspjeh vraća spremljeni niz i reviziju veću za jedan. U bazu se sprema samo zadnja kopija. Nema identifikatora računa u zahtjevu ni izravnog pristupa aplikacijske uloge tablici. Zaštitu provjerava `db/main/tests/551-user-appearance.sql`.
