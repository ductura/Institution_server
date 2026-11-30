# server/review-flags

Područje iz [karte servera](../../docs/server-map.md).

## Što radi

Oznake „za pregled” nastavnika. Za sada samo zastavica autotipkača ([`autotyper/`](autotyper/README.md), A1-AUTOTIPKAC-ZASTAVICA, odluka vlasnika C14 od 30. 11. 2026.): fiksno, determinističko pravilo nad zabilježenim ritmom unosa koje rad označi za pregled. Oznaka je signal da nastavnik pogleda rad, nikad kazna, presuda o autorstvu ni automatska odluka: ništa ne blokira i ne ulazi u ocjenu ni izvoz. Nema modela ni učenja (pravilo 13). Zadano je isključena za svaku ustanovu.

## Tko ga zove

`http` (ruta `work.autotyper-flag.get`).

## Koje podatke dira

Ništa trajno. Razmaci ritma (milisekunde, bez tipki i sadržaja) postoje samo tijekom poziva; postavka se čita iz `config/faculties/<fakultet>/autotyper-flag.json`.

## Što izvozi

Sve iz `autotyper/index.ts`: `evaluateAutotyper`, `isMachineLikeBurst`, pragove (`BURST_MIN`, `CV_MAX`, `REPEAT_TOLERANCE_MS`, `REPEAT_SHARE`, `FLAG_MIN_BURSTS`), `AUTOTYPER_RULE` i čitače postavke (`readAutotyperSetting`, `readAutotyperSettingFile`, `AUTOTYPER_SETTING_OFF`).

## Što ne smije uvoziti

Nijedno drugo područje (`docs/server-map.md` §2): pravilo je čisto, a ritam mu daje `http` iz `database`.
