# review-flags

HTTP rub rute `work.review-flags.get` (IDE-F3-SRV-ZASTAVICE-PRAGOVI, Ductus#2074): nastavnik rada čita tri zastavice „za pregled” (`pasted`, `fast_writing`, `few_revisions`) s pragovima ustanove i prosjekom razreda. Student vlasnik rada, tuđi, nepoznat i neispravan rad dobivaju isti 404 (C-23). Činjenice čita `server/database/review-flags`, prag zalijepljenog teksta je prag fakulteta za `pasted_unknown`, a pragovi brzog pisanja i malo revizija dolaze iz `config/faculties/<fakultet>/review-flags.json` (zadano nema praga). Pravilo i skrivanje prosjeka ispod pet studenata su u `server/review-flags/thresholds`. Odgovor se prije slanja provjerava ugovorom; inače 503.

Zastavica je signal za pregled, ne presuda o autorstvu: ništa ne blokira i ne ulazi u ocjenu. Prikaz `fast_writing` u klijentu čeka odluku vlasnika NF5-Q4; ruta je računa i vraća.
