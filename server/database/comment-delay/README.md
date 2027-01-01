# comment-delay

Luka baze za odgođene komentare i oznaku zadnjeg pregleda (SRV-1703, migracija `20261129100200`). Svaki poziv je jedna `withActor` transakcija nad jednom RPC funkcijom sheme `collaboration`. Odgovor je zatvoren status (`unauthenticated`, `not_found`, `invalid`, `conflict`, `unavailable`), nikad poruka baze. Pravila su u bazi i dokazana su u `db/main/tests/201-comment-delay-bank.sql`.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

`publishListed` u istoj transakciji čita nacrte, uspoređuje ih s navedenim id-jevima (bez obzira na velika i mala slova) i tek tada objavljuje; svaka razlika je `conflict` bez objave. Nacrti se čitaju kroz `list_comment_drafts_v2` (s kriterijem rubrike, OC-22), pa ih bez migracije nije moguće zaključati. Nacrt nastao između čitanja i objave poveća broj objavljenih i vraća cijelu transakciju kao `conflict`; odbacivanje i novi nacrt u istom trenutku i dalje prolaze.

ARH-C1: `publishOnWorks` prima neobavezne id-ove predaja, jedan za svaki rad istim redom (`null`: bez predaje). Svi se provjere prije prve objave; jedna razlika daje `conflict` za cijeli poziv. Pravila su u [shown-submission](../shown-submission/README.md).
