# server/review-flags

Područje iz [karte servera](../../docs/server-map.md).

## Što radi

Oznake „za pregled” nastavnika: zastavica autotipkača ([`autotyper/`](autotyper/README.md), A1-AUTOTIPKAC-ZASTAVICA, odluka vlasnika C14 od 30. 11. 2026.): fiksno, determinističko pravilo nad zabilježenim ritmom unosa koje rad označi za pregled. Oznaka je signal da nastavnik pogleda rad, nikad kazna, presuda o autorstvu ni automatska odluka: ništa ne blokira i ne ulazi u ocjenu ni izvoz. Nema modela ni učenja (pravilo 13). Zadano je isključena za svaku ustanovu.

Uz nju zastavice s pragovima ustanove i prosjekom razreda ([`thresholds/`](thresholds/README.md), IDE-F3-SRV-ZASTAVICE-PRAGOVI): zalijepljeno iznad praga, brzo pisanje i malo revizija. Samo evidencija činjenica, bez ocjene krivnje i bez AI detektora s postotkom; prosjek razreda tek uz najmanje pet studenata.

## Tko ga zove

`http` (rute `work.autotyper-flag.get` i `work.review-flags.get`).

## Koje podatke dira

Ništa trajno. Razmaci ritma (milisekunde, bez tipki i sadržaja) postoje samo tijekom poziva; postavke se čitaju iz `config/faculties/<fakultet>/autotyper-flag.json` i `review-flags.json`.

## Što izvozi

Sve iz `autotyper/index.ts` i `thresholds/index.ts` (`evaluateReviewFlags`, `classComparisonOf`, `inputsPerMinute`, `readReviewFlagsSettingFile` i konstante). Iz `autotyper/index.ts`: `evaluateAutotyper`, `isMachineLikeBurst`, pragove (`BURST_MIN`, `CV_MAX`, `REPEAT_TOLERANCE_MS`, `REPEAT_SHARE`, `FLAG_MIN_BURSTS`), `AUTOTYPER_RULE` i čitače postavke (`readAutotyperSetting`, `readAutotyperSettingFile`, `AUTOTYPER_SETTING_OFF`).

## Što ne smije uvoziti

Nijedno drugo područje (`docs/server-map.md` §2): pravilo je čisto, a ritam mu daje `http` iz `database`.
